package api

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"docgraph/internal/app"
	"docgraph/internal/store"
)

var allowedExt = map[string]bool{"txt": true, "md": true, "docx": true, "pdf": true}

// removeFile 删除物理文件：Windows 上文件可能被杀毒/索引短暂占用，
// 失败时重试几次再放弃，避免留下永远对不上记录的孤儿文件。
func removeFile(path string) error {
	if path == "" {
		return nil
	}
	var err error
	for i := 0; i < 4; i++ {
		if err = os.Remove(path); err == nil || errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if i == 0 {
			// 先改个名：重命名只需目录权限，能立刻让原路径腾出来
			_ = os.Rename(path, path+".deleted")
			path += ".deleted"
			continue
		}
		time.Sleep(time.Duration(i) * 120 * time.Millisecond)
	}
	return err
}

// countRunes 粗算文本字数：合法 UTF-8 按字符数，非 UTF-8（GBK 等）按字节数折半估。
func countRunes(raw []byte) int {
	if utf8.Valid(raw) {
		return utf8.RuneCount(raw)
	}
	return len(raw) / 2
}

func sanitizeName(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." {
		return "unnamed"
	}
	return name
}

func parseID(c *gin.Context, key string) (int64, bool) {
	id, err := strconv.ParseInt(c.Param(key), 10, 64)
	if err != nil || id <= 0 {
		fail(c, http.StatusBadRequest, CodeBadRequest, "非法的 ID")
		return 0, false
	}
	return id, true
}

func (h *Handler) UploadDocument(c *gin.Context) {
	fh, err := c.FormFile("file")
	if err != nil {
		fail(c, http.StatusBadRequest, CodeBadRequest, "未收到文件（表单字段名应为 file）")
		return
	}
	name := sanitizeName(fh.Filename)
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
	if !allowedExt[ext] {
		fail(c, http.StatusUnsupportedMediaType, CodeUnsupportedFmt, "仅支持 .txt / .md / .docx / 文字版 .pdf")
		return
	}
	if fh.Size > app.MaxFileBytes {
		fail(c, http.StatusRequestEntityTooLarge, CodeTooLarge, "文件超过 20MB 上限")
		return
	}

	src, err := fh.Open()
	if err != nil {
		fail(c, http.StatusBadRequest, CodeBadRequest, "文件读取失败")
		return
	}
	defer src.Close()

	tmp, err := os.CreateTemp(h.App.Cfg.FilesDir, "upload-*")
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, "临时文件创建失败")
		return
	}
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmp, hasher), src)
	tmp.Close()
	if copyErr != nil {
		os.Remove(tmp.Name())
		fail(c, http.StatusInternalServerError, CodeInternal, "文件写入失败")
		return
	}
	if written > app.MaxFileBytes {
		os.Remove(tmp.Name())
		fail(c, http.StatusRequestEntityTooLarge, CodeTooLarge, "文件超过 20MB 上限")
		return
	}

	// txt/md 在落库前就能算出字数：超过上限当场拒绝，
	// 不必等解析任务跑起来再失败，也不会在库里留下一条注定失败的记录。
	if ext == "txt" || ext == "md" {
		if raw, rerr := os.ReadFile(tmp.Name()); rerr == nil {
			if n := countRunes(raw); n > app.MaxDocRunes {
				os.Remove(tmp.Name())
				fail(c, http.StatusRequestEntityTooLarge, CodeTooLarge,
					"正文约 "+strconv.Itoa(n)+" 字，超过 "+strconv.Itoa(app.MaxDocRunes)+" 字上限，请按章节拆分后上传")
				return
			}
		}
	}

	sha := hex.EncodeToString(hasher.Sum(nil))
	existing, err := h.App.Store.FindDocumentBySHA(sha)
	if err != nil {
		os.Remove(tmp.Name())
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	if existing != nil {
		// 只有「失败」的记录允许被同内容文件覆盖重传：
		// 之前失败文档永远卡着这条 sha，用户改了文件内容也删不掉记录，只能先手动删。
		if existing.Status != "failed" {
			os.Remove(tmp.Name())
			failData(c, http.StatusConflict, CodeDuplicate, "该文件已上传过", gin.H{
				"id": existing.ID, "file_name": existing.FileName,
			})
			return
		}
		oldPath, derr := h.App.Store.DeleteDocument(existing.ID)
		if derr != nil {
			os.Remove(tmp.Name())
			fail(c, http.StatusInternalServerError, CodeInternal, "清理上次失败记录失败："+derr.Error())
			return
		}
		_ = removeFile(oldPath)
	}

	final := filepath.Join(h.App.Cfg.FilesDir, sha+"."+ext)
	_ = os.Remove(final)
	if err := os.Rename(tmp.Name(), final); err != nil {
		os.Remove(tmp.Name())
		fail(c, http.StatusInternalServerError, CodeInternal, "文件落盘失败")
		return
	}

	doc := &store.Document{
		FileName:   name,
		StoredPath: final,
		Ext:        ext,
		SizeBytes:  written,
		SHA256:     sha,
		Status:     "uploaded",
	}
	if err := h.App.Store.CreateDocument(doc); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	jobID, err := h.App.SubmitParse(doc.ID)
	if err != nil {
		if errors.Is(err, store.ErrActiveJob) {
			fail(c, http.StatusConflict, CodeActiveJob, "该文档已有正在运行的任务")
			return
		}
		// 任务已入库但未入队：返回文档，由前端轮询看到失败状态
		ok(c, gin.H{"document": doc, "job_id": jobID, "warning": err.Error()})
		return
	}
	ok(c, gin.H{"document": doc, "job_id": jobID})
}

func (h *Handler) ListDocuments(c *gin.Context) {
	list, err := h.App.Store.ListDocuments(c.Query("status"))
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"items": list})
}

func (h *Handler) GetDocument(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	doc, err := h.App.Store.GetDocument(id)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "文档不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	chunkCount, _ := h.App.Store.CountChunks(id)
	latestJob, _ := h.App.Store.LatestAnyJob(id)
	current, _ := h.App.Store.CurrentVersion(id)

	versionNo := 0
	if current != nil {
		versionNo = current.VersionNo
	}
	ok(c, gin.H{
		"document":           doc,
		"chunk_count":        chunkCount,
		"current_version_no": versionNo,
		"latest_job":         latestJob,
	})
}

func (h *Handler) DeleteDocument(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	path, err := h.App.Store.DeleteDocument(id)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "文档不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	// 文件删不掉要如实告诉用户（记录已删、文件还在），不要假装清理成功
	if err := removeFile(path); err != nil {
		log.Printf("删除源文件失败 path=%s err=%v", path, err)
		ok(c, gin.H{"deleted": id, "warning": "记录已删除，但源文件暂时删不掉（可能被其他程序占用）：" + err.Error()})
		return
	}
	ok(c, gin.H{"deleted": id})
}

func (h *Handler) AnalyzeDocument(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	// 先同步校验模型配置：未配置时立即报错，而不是入队后静默失败
	if err := h.App.CheckModel(); err != nil {
		msg := strings.TrimPrefix(err.Error(), "[config] ")
		fail(c, http.StatusBadRequest, CodeModelConfig, "模型未配置："+msg+"。请到「设置」页填写 DeepSeek API Key，或切换到 Ollama 后重试")
		return
	}
	jobID, err := h.App.SubmitAnalyze(id)
	switch {
	case errors.Is(err, store.ErrActiveJob):
		fail(c, http.StatusConflict, CodeActiveJob, "该文档已有正在运行的任务")
		return
	case errors.Is(err, app.ErrNoChunks):
		fail(c, http.StatusConflict, CodeNoTextLayer, "该文档还没有解析切片：请先在工作台「更多 → 重新解析」跑一次解析")
		return
	case errors.Is(err, store.ErrNotFound):
		fail(c, http.StatusNotFound, CodeNotFound, "文档不存在")
		return
	case err != nil:
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"job_id": jobID})
}

func (h *Handler) RetryDocument(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	doc, err := h.App.Store.GetDocument(id)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "文档不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	if doc.Status != "failed" {
		// 兼容旧数据：状态没落 failed 但最新任务确实失败了，也允许重试
		if last, _ := h.App.Store.LatestAnyJob(id); last == nil || last.Status != "failed" {
			fail(c, http.StatusConflict, CodeBadRequest, "只有失败状态可以重试")
			return
		}
	}
	jobID, err := h.App.SubmitRetry(id)
	if errors.Is(err, store.ErrActiveJob) {
		fail(c, http.StatusConflict, CodeActiveJob, "该文档已有正在运行的任务")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"job_id": jobID})
}

// ReparseDocument 用当前保存的源文件重新解析（切分与字数都会重算）。
func (h *Handler) ReparseDocument(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	jobID, err := h.App.SubmitReparse(id)
	switch {
	case errors.Is(err, store.ErrActiveJob):
		fail(c, http.StatusConflict, CodeActiveJob, "该文档已有正在运行的任务")
		return
	case errors.Is(err, store.ErrNotFound):
		fail(c, http.StatusNotFound, CodeNotFound, "文档不存在")
		return
	case err != nil:
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"job_id": jobID})
}

func (h *Handler) ListJobs(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	jobs, err := h.App.Store.ListJobs(id)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"items": jobs})
}

func (h *Handler) GetJob(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	job, err := h.App.Store.GetJob(id)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "任务不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, job)
}

func (h *Handler) ListVersions(c *gin.Context) {
	id, okID := parseID(c, "id")
	if !okID {
		return
	}
	list, err := h.App.Store.ListVersions(id)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"items": list})
}

func (h *Handler) GetChunks(c *gin.Context) {
	docID, okID := parseID(c, "id")
	if !okID {
		return
	}
	raw := strings.TrimSpace(c.Query("ids"))
	if raw == "" {
		// 不带 ids 时返回该文档切片列表（调试与切片预览用），最多 500 片
		list, err := h.App.Store.ListChunks(docID)
		if err != nil {
			fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
			return
		}
		if len(list) > 500 {
			list = list[:500]
		}
		ok(c, gin.H{"items": list, "truncated": len(list) == 500})
		return
	}
	ids := strings.Split(raw, ",")
	if len(ids) > 50 {
		ids = ids[:50]
	}
	for i := range ids {
		ids[i] = strings.TrimSpace(ids[i])
	}
	list, err := h.App.Store.ChunksByIDs(docID, ids)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"items": list})
}

func (h *Handler) GetVersion(c *gin.Context) {
	id, okID := parseID(c, "vid")
	if !okID {
		return
	}
	version, extraction, err := h.App.Store.GetVersionExtraction(id)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "版本不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	diagrams, _ := h.App.Store.ListDiagrams(id)
	ok(c, gin.H{"version": version, "extraction": extraction, "diagrams": diagrams})
}

// SetCurrentVersion 把指定版本设为当前版本（只移动指针，不生成新版本）。
func (h *Handler) SetCurrentVersion(c *gin.Context) {
	vid, okID := parseID(c, "vid")
	if !okID {
		return
	}
	ver, err := h.App.Store.GetVersion(vid)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "版本不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	if err := h.App.Store.SetCurrentVersion(ver.DocumentID, vid); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"ok": true, "version_id": vid})
}
