package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"docgraph/internal/analyze"
	"docgraph/internal/diagram"
	"docgraph/internal/store"
)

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
	total := len(ext.Roles) + len(ext.Features) + len(ext.Processes) +
		len(ext.States) + len(ext.Fields) + len(ext.Issues)
	if total == 0 {
		fail(c, http.StatusBadRequest, CodeSchemaInvalid, "结构化数据为空：角色/功能/流程/状态/字段/问题至少保留一项")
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
		downloadName = sanitizeName(name) + "-v" + strconv.Itoa(version.VersionNo)
	}
	disposition := func(ext, label string) string {
		return fmt.Sprintf(`attachment; filename="%s.%s"; filename*=UTF-8''%s`,
			base, ext, url.PathEscape(label+"."+ext))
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
