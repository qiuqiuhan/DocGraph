package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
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

	mu         sync.Mutex        // 保护 stopping
	stopping   bool              // 进程正在退出：不再执行新任务
	jobCtx     context.Context   // 所有任务共享的父 context，退出时统一取消
	cancelJobs context.CancelFunc
}

func New(st *store.Store, cfg *config.Config) *App {
	a := &App{Store: st, Cfg: cfg}
	// 退出时先 cancel 这个 context：正在跑的模型调用会被立刻中断，进程不必等它超时
	a.jobCtx, a.cancelJobs = context.WithCancel(context.Background())
	a.Queue = job.New(2, 64, a.Run)
	return a
}

// Shutdown 优雅退出：停止接收任务 → 取消进行中的调用 → 把排队/运行中的任务与文档标记为失败。
// 这样下次启动不会看到「解析中」这类永远不动的状态。
func (a *App) Shutdown(timeout time.Duration) {
	a.mu.Lock()
	if a.stopping {
		a.mu.Unlock()
		return
	}
	a.stopping = true
	a.mu.Unlock()

	a.cancelJobs()
	if err := a.Store.FailActiveJobs("9002", "程序退出，任务已取消"); err != nil {
		log.Printf("退出时清理任务失败: %v", err)
	}
	if ok := a.Queue.Stop(timeout); !ok {
		log.Printf("worker 未在 %s 内退出，直接退出进程", timeout)
	}
}

// isStopping 报告进程是否正在退出。
func (a *App) isStopping() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.stopping
}

func (a *App) Run(t job.Task) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("job %d panic: %v", t.JobID, r)
			_ = a.Store.FinishJob(t.JobID, "9001", "任务异常终止", 0)
			_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr("任务异常终止"))
		}
	}()

	// 已经在退出：队列里剩下的任务直接判失败，不再消耗模型调用与磁盘写入
	if a.isStopping() {
		_ = a.Store.FinishJob(t.JobID, "9002", "程序正在退出，任务未执行", 0)
		return
	}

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
		// 这里必须落 failed：落回 parsed 会让文档看起来「已解析、没失败」，
		// 重试接口又只认 failed，用户点「重新分析」会一直被拒。
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr(msg))
		return
	}

	_ = a.Store.UpdateDocStatus(t.DocumentID, "analyzing", nil, nil, nil)

	// 挂在 jobCtx 上：进程退出时 cancel 会让模型调用立刻返回，不必等 20 分钟超时
	ctx, cancel := context.WithTimeout(a.jobCtx, 20*time.Minute)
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
		// 失败一定要写 failed，前端才给「重试」入口，重试接口也才放行
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr(msg))
		log.Printf("analyze failed doc=%d: %v", t.DocumentID, err)
		return
	}

	// 长分析期间文档可能已被删除：先确认还在，避免写版本时撞外键
	if _, err := a.Store.GetDocument(t.DocumentID); err != nil {
		_ = a.Store.FinishJob(t.JobID, "1002", "文档已被删除", 0)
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
		_ = a.Store.UpdateDocStatus(t.DocumentID, "failed", nil, nil, strPtr("版本入库失败，可重试"))
		return
	}

	pageCount := 0
	if doc.PageCount != nil {
		pageCount = *doc.PageCount
	}
	// 只更新状态与页数：char_count 是解析阶段测出的正文字数，
	// 分析阶段写回 ext.Doc.CharCount 会把真实字数覆盖成模型估的值（甚至 0）。
	_ = a.Store.UpdateDocStatus(t.DocumentID, "completed", &pageCount, nil, nil)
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
	case errors.Is(err, parser.ErrEmptyText):
		return "1008", "文档正文为空：文件里没有任何可解析的文字（空文件或只有空白），请检查内容后重新上传"
	case errors.Is(err, parser.ErrNoTextLayer):
		return "1007", "未检测到文本层（疑似扫描件/图片型 PDF），V1.1 不支持 OCR，请上传文字版文档"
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
	return jobID, a.enqueue(jobID, docID, "parse")
}

// SubmitReparse 重新解析：清空状态重跑解析任务（attempt 继续累加），
// 解析成功后切片与字数都会按当前文件重算。
func (a *App) SubmitReparse(docID int64) (int64, error) {
	doc, err := a.Store.GetDocument(docID)
	if err != nil {
		return 0, err
	}
	if doc.Status == "parsing" || doc.Status == "analyzing" {
		return 0, store.ErrActiveJob
	}
	if doc.Status == "uploaded" {
		// 上传后还没解析过：这次也算首次解析
		return a.SubmitParse(docID)
	}
	jobID, err := a.Store.CreateRetryJob(docID, "parse")
	if err != nil {
		return 0, err
	}
	return jobID, a.enqueue(jobID, docID, "parse")
}

// SubmitRetry 为失败文档按「有没有切片」自动选择重试解析还是重试分析。
func (a *App) SubmitRetry(docID int64) (int64, error) {
	jobType := "parse"
	if n, _ := a.Store.CountChunks(docID); n > 0 {
		jobType = "analyze"
	}
	jobID, err := a.Store.CreateRetryJob(docID, jobType)
	if err != nil {
		return 0, err
	}
	return jobID, a.enqueue(jobID, docID, jobType)
}

// enqueue 把任务放进队列；入队失败（队列满/已关闭）时立刻把任务标失败，
// 避免留下一条永远 queued 的记录让前端一直转圈。
func (a *App) enqueue(jobID, docID int64, jobType string) error {
	if a.Queue.Submit(job.Task{JobID: jobID, DocumentID: docID, Type: jobType}) {
		return nil
	}
	_ = a.Store.FinishJob(jobID, "9001", "任务队列已满或程序正在退出，请稍后重试", 0)
	_ = a.Store.UpdateDocStatus(docID, "failed", nil, nil, strPtr("任务未能入队，请重试"))
	return errors.New("queue full")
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
	// 重新分析也走「重试任务」：attempt 会 1、2、3… 累计，
	// 用 CreateJob 会让每次分析都是 attempt=1，看不出试了几次。
	jobID, err := a.Store.CreateRetryJob(docID, "analyze")
	if err != nil {
		return 0, err
	}
	return jobID, a.enqueue(jobID, docID, "analyze")
}

func strPtr(s string) *string { return &s }