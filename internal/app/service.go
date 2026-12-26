package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	"docgraph/internal/ai"
	"docgraph/internal/analyze"
	"docgraph/internal/chunker"
	"docgraph/internal/config"
	"docgraph/internal/diagram"
	"docgraph/internal/job"
	"docgraph/internal/parser"
	"docgraph/internal/store"
)

var (
	ErrNoChunks   = errors.New("该文档还没有解析切片")
	ErrBadStatus  = errors.New("当前文档状态不允许该操作")
)

const (
	MaxFileBytes   = 20 << 20 // 20MB
	MaxPages       = 300
	MaxDocRunes    = 50000
	MaxChunkCount  = 2000
	mimeExtAllowed = "txt,md,docx,pdf"
)

// App 聚合依赖，供 API 层与后台任务共用。
type App struct {
	Store *store.Store
	Cfg   *config.Config
	Queue *job.Queue
}

func New(st *store.Store, cfg *config.Config) *App {
	a := &App{Store: st, Cfg: cfg}
	a.Queue = job.New(2, 64, a.Run)
	return a
}

func (a *App) Run(t job.Task) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("job %d panic: %v", t.JobID, r)
			_ = a.Store.FinishJob(t.JobID, "9001", "任务异常终止", 0)
			_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr("任务异常终止"))
		}
	}()

	switch t.Type {
	case "parse":
		a.runParse(t)
	case "analyze":
		a.runAnalyze(t)
	default:
		_ = a.Store.FinishJob(t.JobID, "9001", "未知任务类型", 0)
	}
}

func (a *App) runParse(t job.Task) {
	_ = a.Store.StartJob(t.JobID)
	_ = a.Store.UpdateDocStatus(t.DocumentID, "parsing", nil, nil, nil)
	_ = a.Store.UpdateJobProgress(t.JobID, 10, "parsing")

	doc, err := a.Store.GetDocument(t.DocumentID)
	if err != nil {
		_ = a.Store.FinishJob(t.JobID, "1002", "文档不存在", 0)
		return
	}

	parsed, err := parser.Parse(doc.StoredPath)
	if err != nil {
		code, msg := classifyParseError(err)
		_ = a.Store.FinishJob(t.JobID, code, msg, 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr(msg))
		return
	}
	if parsed.PageCount > MaxPages {
		msg := "PDF 页数超过 300 页上限"
		_ = a.Store.FinishJob(t.JobID, "1005", msg, 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr(msg))
		return
	}
	if parsed.CharCount > MaxDocRunes {
		msg := "正文字数超过 5 万上限，请按章节拆分后上传"
		_ = a.Store.FinishJob(t.JobID, "1005", msg, 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr(msg))
		return
	}

	_ = a.Store.UpdateJobProgress(t.JobID, 50, "chunking")
	chunks := chunker.Build(parsed.Blocks, chunker.DefaultOptions())
	if len(chunks) == 0 {
		msg := "未切分出有效文本块"
		_ = a.Store.FinishJob(t.JobID, "1007", msg, 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr(msg))
		return
	}
	if len(chunks) > MaxChunkCount {
		chunks = chunks[:MaxChunkCount]
	}

	inputs := make([]store.ChunkInput, len(chunks))
	for i, c := range chunks {
		inputs[i] = store.ChunkInput{
			OrderIndex:   c.OrderIndex,
			SectionTitle: c.SectionTitle,
			SectionPath:  c.SectionPath,
			Level:        c.Level,
			PageNo:       c.PageNo,
			CharStart:    c.CharStart,
			CharEnd:      c.CharEnd,
			Content:      c.Content,
		}
	}
	if err := a.Store.ReplaceChunks(t.DocumentID, inputs); err != nil {
		_ = a.Store.FinishJob(t.JobID, "9001", "切片入库失败: "+err.Error(), 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr("切片入库失败"))
		return
	}

	_ = a.Store.UpdateJobProgress(t.JobID, 90, "finalizing")
	pageCount := parsed.PageCount
	charCount := parsed.CharCount
	_ = a.Store.UpdateDocStatus(t.DocumentID, "parsed", &pageCount, &charCount, nil)
	_ = a.Store.FinishJob(t.JobID, "", "", 100)
	log.Printf("parse done doc=%d chunks=%d chars=%d", t.DocumentID, len(inputs), charCount)
}

// runAnalyze 执行六阶段结构化提取并生成图表、写入新版本。
func (a *App) runAnalyze(t job.Task) {
	_ = a.Store.StartJob(t.JobID)
	_ = a.Store.UpdateJobProgress(t.JobID, 5, "preparing")

	doc, err := a.Store.GetDocument(t.DocumentID)
	if err != nil {
		_ = a.Store.FinishJob(t.JobID, "1002", "文档不存在", 0)
		return
	}
	chunks, err := a.Store.ListChunks(t.DocumentID)
	if err != nil || len(chunks) == 0 {
		_ = a.Store.FinishJob(t.JobID, "1007", "该文档还没有解析切片，请先重新解析", 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr("缺少解析切片"))
		return
	}

	settings, err := a.Store.AllSettings()
	if err != nil {
		_ = a.Store.FinishJob(t.JobID, "9001", err.Error(), 0)
		return
	}
	client, err := ai.NewClient(settings)
	if err != nil {
		msg := "模型未配置：" + err.Error() + "，请到设置页配置 DeepSeek API Key 或 Ollama"
		_ = a.Store.FinishJob(t.JobID, "2001", msg, 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "parsed", nil, nil, strPtr(msg))
		return
	}

	_ = a.Store.UpdateDocStatus(t.DocumentID, "analyzing", nil, nil, nil)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()

	pipe := &analyze.Pipeline{
		Client: client,
		Chunks: chunks,
		OnProgress: func(pct int, stage string) {
			jobPct := 10 + pct*85/100
			_ = a.Store.UpdateJobProgress(t.JobID, jobPct, stage)
		},
		Log: log.Printf,
	}
	ext, stats, err := pipe.Run(ctx)
	if err != nil {
		code, msg := classifyAnalyzeError(err)
		_ = a.Store.FinishJob(t.JobID, code, msg, 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "parsed", nil, nil, strPtr(msg))
		log.Printf("analyze failed doc=%d: %v", t.DocumentID, err)
		return
	}

	_ = a.Store.UpdateJobProgress(t.JobID, 97, "diagrams")
	diagrams, warnings := diagram.BuildAll(ext)
	rows := make([]store.Diagram, 0, len(diagrams))
	seenKey := map[string]bool{}
	for _, d := range diagrams {
		// 兜底：模型可能给出重复的流程/状态 id，图 key 必须唯一
		uniq := d.Type + "|" + d.Key
		if seenKey[uniq] {
			continue
		}
		seenKey[uniq] = true
		nodeMapJSON, _ := json.Marshal(d.NodeMap)
		rows = append(rows, store.Diagram{
			Type:          d.Type,
			Key:           d.Key,
			Title:         d.Title,
			MermaidSource: d.Source,
			NodeMapJSON:   string(nodeMapJSON),
			OrderIndex:    d.OrderIndex,
		})
	}

	body, err := json.MarshalIndent(ext, "", "  ")
	if err != nil {
		_ = a.Store.FinishJob(t.JobID, "9001", "结构化结果序列化失败: "+err.Error(), 0)
		return
	}

	note := fmt.Sprintf("自动分析：%d 次调用、%d 提示 / %d 输出 tokens", stats.Calls, stats.PromptTokens, stats.CompletionTokens)
	if len(warnings) > 0 {
		note += "；" + strings.Join(warnings, "；")
	}
	modelName := stats.Model
	if modelName == "" {
		modelName = client.Model
	}
	provider := client.Provider
	elapsed := int(stats.Elapsed / time.Millisecond)
	inputChars := ext.Doc.CharCount
	ver := &store.Version{
		DocumentID:       t.DocumentID,
		Source:           "ai",
		Note:             &note,
		Provider:         &provider,
		ModelName:        &modelName,
		PromptVersion:    strPtr("v1.1.0"),
		InputChars:       &inputChars,
		PromptTokens:     &stats.PromptTokens,
		CompletionTokens: &stats.CompletionTokens,
		ElapsedMS:        &elapsed,
	}
	if err := a.Store.CreateVersion(ver, string(body), rows); err != nil {
		_ = a.Store.FinishJob(t.JobID, "9001", "版本入库失败: "+err.Error(), 0)
		_ = a.Store.UpdateDocStatus(t.DocumentID, "parsed", nil, nil, strPtr("版本入库失败，可重试"))
		return
	}

	pageCount := 0
	if doc.PageCount != nil {
		pageCount = *doc.PageCount
	}
	_ = a.Store.UpdateDocStatus(t.DocumentID, "completed", &pageCount, &inputChars, nil)
	_ = a.Store.FinishJob(t.JobID, "", "", 100)
	log.Printf("analyze done doc=%d version=v%d nodes=%d diagrams=%d tokens=%d/%d",
		t.DocumentID, ver.VersionNo, len(ext.Processes), len(rows), stats.PromptTokens, stats.CompletionTokens)
}

func classifyAnalyzeError(err error) (string, string) {
	switch {
	case ai.IsKind(err, "config"):
		return "2001", "模型未配置：" + err.Error()
	case ai.IsKind(err, "auth"):
		return "2002", "模型鉴权失败：" + err.Error()
	case ai.IsKind(err, "timeout"), ai.IsKind(err, "rate"), ai.IsKind(err, "network"):
		return "2003", "模型调用失败（网络或限流）：" + err.Error()
	case ai.IsKind(err, "badjson"):
		return "2004", "模型输出不合规（重试后仍无法解析）：" + err.Error()
	default:
		return "2005", "结构化提取失败：" + err.Error()
	}
}

func classifyParseError(err error) (string, string) {
	switch {
	case errors.Is(err, parser.ErrNoTextLayer):
		return "1007", "未检测到文本层（疑似扫描件），V1.1 不支持 OCR"
	case errors.Is(err, parser.ErrUnsupported):
		return "1006", "不支持的文档格式"
	case errors.Is(err, os.ErrNotExist):
		return "1002", "源文件已丢失，请重新上传"
	default:
		return "9001", "解析失败: " + err.Error()
	}
}

// SubmitParse 为文档创建解析任务并入队。
func (a *App) SubmitParse(docID int64) (int64, error) {
	jobID, err := a.Store.CreateJob(docID, "parse")
	if err != nil {
		return 0, err
	}
	if !a.Queue.Submit(job.Task{JobID: jobID, DocumentID: docID, Type: "parse"}) {
		_ = a.Store.FinishJob(jobID, "9001", "任务队列已满，请稍后重试", 0)
		return jobID, errors.New("queue full")
	}
	return jobID, nil
}

// SubmitRetry 为失败文档重新创建任务。
func (a *App) SubmitRetry(docID int64) (int64, error) {
	jobType := "parse"
	if n, _ := a.Store.CountChunks(docID); n > 0 {
		jobType = "analyze"
	}
	jobID, err := a.Store.CreateRetryJob(docID, jobType)
	if err != nil {
		return 0, err
	}
	if !a.Queue.Submit(job.Task{JobID: jobID, DocumentID: docID, Type: jobType}) {
		_ = a.Store.FinishJob(jobID, "9001", "任务队列已满，请稍后重试", 0)
		return jobID, errors.New("queue full")
	}
	return jobID, nil
}

// CheckModel 同步校验模型配置。
// 若配置不可用，让接口直接返回 2001，避免任务已入队但立刻失败、前端只看到"没反应"。
func (a *App) CheckModel() error {
	settings, err := a.Store.AllSettings()
	if err != nil {
		return err
	}
	_, err = ai.NewClient(settings)
	return err
}

// SubmitAnalyze 为已解析文档创建 AI 分析任务。
func (a *App) SubmitAnalyze(docID int64) (int64, error) {
	doc, err := a.Store.GetDocument(docID)
	if err != nil {
		return 0, err
	}
	if doc.Status == "parsing" || doc.Status == "analyzing" {
		return 0, store.ErrActiveJob
	}
	count, err := a.Store.CountChunks(docID)
	if err != nil {
		return 0, err
	}
	if count == 0 {
		return 0, ErrNoChunks
	}
	jobID, err := a.Store.CreateJob(docID, "analyze")
	if err != nil {
		return 0, err
	}
	if !a.Queue.Submit(job.Task{JobID: jobID, DocumentID: docID, Type: "analyze"}) {
		_ = a.Store.FinishJob(jobID, "9001", "任务队列已满，请稍后重试", 0)
		return jobID, errors.New("queue full")
	}
	return jobID, nil
}

func strPtr(s string) *string { return &s }