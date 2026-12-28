package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"docgraph/internal/analyze"
	"docgraph/internal/diagram"
	"docgraph/internal/store"
)

// 文件名里 Windows 不允许的字符（含冒号：状态迁移 key 里就带 `state:S-01`）
var unsafeFileName = regexp.MustCompile(`[\\/:*?"<>|\x00-\x1f]`)

// safeFileName 把任意标题压成合法文件名片段。
func safeFileName(s string) string {
	s = unsafeFileName.ReplaceAllString(strings.TrimSpace(s), "-")
	s = strings.Trim(s, " .-")
	if s == "" {
		return "docgraph"
	}
	if r := []rune(s); len(r) > 80 {
		s = string(r[:80])
	}
	return s
}

// head 取前 n 条，用来把校验记录压进一段错误文案里。
func head(list []string, n int) []string {
	if len(list) <= n {
		return list
	}
	return list[:n]
}

type saveVersionReq struct {
	Extraction string `json:"extraction"`
	Note       string `json:"note"`
}

// SaveVersion 保存手工编辑后的结构化 JSON：校验→重建图表→生成新版本并设为当前。
func (h *Handler) SaveVersion(c *gin.Context) {
	vid, okID := parseID(c, "vid")
	if !okID {
		return
	}
	base, _, err := h.App.Store.GetVersionExtraction(vid)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "版本不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	var req saveVersionReq
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, CodeBadRequest, "请求体不合法")
		return
	}
	raw := strings.TrimSpace(req.Extraction)
	if raw == "" {
		fail(c, http.StatusBadRequest, CodeBadRequest, "结构化 JSON 不能为空")
		return
	}

	var ext analyze.Extraction
	if err := json.Unmarshal([]byte(raw), &ext); err != nil {
		fail(c, http.StatusBadRequest, CodeModelBadJSON, "JSON 解析失败："+truncate(err.Error(), 200))
		return
	}
	// 手工 JSON 也要过一遍和模型输出同一套一致性校验：
	// 非法/重复 ID、悬空引用、找不到原文依据的问题都会被清掉，
	// 否则会存进一个「看起来成功、打开却全是空图」的版本。
	chunks, err := h.App.Store.ListChunks(base.DocumentID)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	allowed := make(map[string]bool, len(chunks))
	for _, ch := range chunks {
		allowed[ch.ChunkID] = true
	}
	report := analyze.Repair(&ext, allowed)

	total := len(ext.Roles) + len(ext.Features) + len(ext.Processes) +
		len(ext.States) + len(ext.Fields) + len(ext.Issues)
	if total == 0 {
		msg := "结构化数据为空：角色/功能/流程/状态/字段/问题至少保留一项"
		if len(report) > 0 {
			msg += "。校验时被清掉的原因：" + strings.Join(head(report, 3), "；")
		}
		fail(c, http.StatusBadRequest, CodeSchemaInvalid, msg)
		return
	}
	if ext.SchemaVersion == "" {
		ext.SchemaVersion = "1.1"
	}
	if ext.EvidenceMap == nil {
		ext.EvidenceMap = map[string][]string{}
	}
	normalized, err := json.Marshal(ext)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}

	built, warns := diagram.BuildAll(&ext)
	// 一致性校验记录也一起返回：前端据此提示「为什么节点比输入的少」
	warns = append(warns, report...)
	diagrams := make([]store.Diagram, 0, len(built))
	seenKey := map[string]bool{}
	for _, d := range built {
		uniq := d.Type + "|" + d.Key
		if seenKey[uniq] {
			continue
		}
		seenKey[uniq] = true
		nodeMapJSON, _ := json.Marshal(d.NodeMap)
		diagrams = append(diagrams, store.Diagram{
			Type:          d.Type,
			Key:           d.Key,
			Title:         d.Title,
			MermaidSource: d.Source,
			NodeMapJSON:   string(nodeMapJSON),
			OrderIndex:    d.OrderIndex,
		})
	}
	note := strings.TrimSpace(req.Note)
	if note == "" {
		note = "手工编辑保存"
	}
	v := &store.Version{
		DocumentID:      base.DocumentID,
		ParentVersionID: &vid,
		Source:          "manual",
		Note:            &note,
		Provider:        base.Provider,
		ModelName:       base.ModelName,
		PromptVersion:   base.PromptVersion,
		InputChars:      base.InputChars,
	}
	if err := h.App.Store.CreateVersion(v, string(normalized), diagrams); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, "写入版本失败："+err.Error())
		return
	}
	if err := h.App.Store.SetCurrentVersion(base.DocumentID, v.ID); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	v.IsCurrent = true
	ok(c, gin.H{"version": v, "warnings": warns, "diagram_count": len(diagrams)})
}

// DeleteVersion 删除一个历史版本（最后一个版本不允许删，否则文档就没有任何结果了）。
func (h *Handler) DeleteVersion(c *gin.Context) {
	vid, okID := parseID(c, "vid")
	if !okID {
		return
	}
	v, err := h.App.Store.GetVersion(vid)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "版本不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	all, err := h.App.Store.ListVersions(v.DocumentID)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	if len(all) <= 1 {
		fail(c, http.StatusConflict, CodeBadRequest, "至少要保留一个版本，无法删除最后一个版本；如需清空请删除整份文档")
		return
	}
	if err := h.App.Store.DeleteVersion(vid); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	// 删掉的是当前版本：把剩下的最新版本顶上，避免出现「没有任何 current 版本」的文档
	if v.IsCurrent {
		if rest, err := h.App.Store.ListVersions(v.DocumentID); err == nil && len(rest) > 0 {
			_ = h.App.Store.SetCurrentVersion(v.DocumentID, rest[0].ID)
		}
	}
	ok(c, gin.H{"deleted": vid})
}

type updateDiagramReq struct {
	MermaidSource string `json:"mermaid_source"`
}

// UpdateDiagram 就地保存单张图的 Mermaid 源码（同一版本内修改，不产生新版本）。
func (h *Handler) UpdateDiagram(c *gin.Context) {
	vid, okVID := parseID(c, "vid")
	if !okVID {
		return
	}
	did, okDID := parseID(c, "did")
	if !okDID {
		return
	}
	var req updateDiagramReq
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, CodeBadRequest, "请求体不合法")
		return
	}
	src := strings.TrimSpace(req.MermaidSource)
	if src == "" {
		fail(c, http.StatusBadRequest, CodeBadRequest, "Mermaid 源码不能为空")
		return
	}
	list, err := h.App.Store.ListDiagrams(vid)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	found := false
	for _, d := range list {
		if d.ID == did {
			found = true
			break
		}
	}
	if !found {
		fail(c, http.StatusNotFound, CodeNotFound, "该版本下没有这张图")
		return
	}
	if err := h.App.Store.UpdateDiagramSource(did, src); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ok(c, gin.H{"ok": true, "diagram_id": did})
}

// ExportVersion 导出：format=json 导出结构化+溯源完整数据，format=mmd 导出 Mermaid 源码。
func (h *Handler) ExportVersion(c *gin.Context) {
	vid, okID := parseID(c, "vid")
	if !okID {
		return
	}
	version, extraction, err := h.App.Store.GetVersionExtraction(vid)
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, CodeNotFound, "版本不存在")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	diagrams, err := h.App.Store.ListDiagrams(vid)
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	base := "docgraph-v" + strconv.Itoa(version.VersionNo)
	downloadName := base
	if doc, err := h.App.Store.GetDocument(version.DocumentID); err == nil && doc != nil {
		name := doc.FileName
		if i := strings.LastIndex(name, "."); i > 0 {
			name = name[:i]
		}
		downloadName = safeFileName(name) + "-v" + strconv.Itoa(version.VersionNo)
	}
	// label 已经过 safeFileName（去掉 \ / : * ? " < > | 与控制字符），
	// 否则单图导出名会带上 `state:S-01` 里的冒号，Windows 直接拒绝保存。
	disposition := func(ext, label string) string {
		return fmt.Sprintf(`attachment; filename="%s.%s"; filename*=UTF-8''%s`,
			safeFileName(base), ext, url.PathEscape(safeFileName(label)+"."+ext))
	}

	switch strings.ToLower(strings.TrimSpace(c.Query("format"))) {
	case "", "json":
		body, err := json.MarshalIndent(gin.H{
			"version":    version,
			"extraction": json.RawMessage(extraction),
			"diagrams":   diagrams,
		}, "", "  ")
		if err != nil {
			fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
			return
		}
		c.Header("Content-Disposition", disposition("json", downloadName))
		c.Data(http.StatusOK, "application/json; charset=utf-8", body)
	case "mmd":
		var b strings.Builder
		if raw := strings.TrimSpace(c.Query("diagram")); raw != "" {
			if did, err := strconv.ParseInt(raw, 10, 64); err == nil {
				for _, d := range diagrams {
					if d.ID == did {
						c.Header("Content-Disposition", disposition("mmd", downloadName+"-"+d.Key))
						c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(d.MermaidSource))
						return
					}
				}
			}
			fail(c, http.StatusNotFound, CodeNotFound, "该版本下没有这张图")
			return
		}
		for i, d := range diagrams {
			if i > 0 {
				b.WriteString("\n\n")
			}
			b.WriteString("%% ")
			b.WriteString(d.Title)
			b.WriteString(" (")
			b.WriteString(d.Type)
			b.WriteString(")\n")
			b.WriteString(d.MermaidSource)
			b.WriteString("\n")
		}
		c.Header("Content-Disposition", disposition("mmd", downloadName))
		c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(b.String()))
	default:
		fail(c, http.StatusBadRequest, CodeBadRequest, "不支持的导出格式：仅支持 json / mmd（PNG 由前端生成）")
	}
}
