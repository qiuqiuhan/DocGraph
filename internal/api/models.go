package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"docgraph/internal/store"
)

type modelInfo struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	ContextWindow int    `json:"context_window"`
	MaxOutput     int    `json:"max_output_tokens"`
}

// ListModels 拉取当前提供方可用模型，供设置页下拉选择。
func (h *Handler) ListModels(c *gin.Context) {
	all, err := h.App.Store.AllSettings()
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()

	switch all[store.KeyProvider] {
	case "deepseek":
		key := all[store.KeyDeepSeekAPIKey]
		base := strings.TrimRight(all[store.KeyDeepSeekBaseURL], "/")
		if key == "" && strings.Contains(strings.ToLower(base), "deepseek.com") {
			fail(c, http.StatusBadRequest, CodeModelConfig, "尚未填写该服务的 API Key")
			return
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/models", nil)
		if err != nil {
			fail(c, http.StatusBadRequest, CodeModelConfig, "Base URL 非法: "+err.Error())
			return
		}
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		body, err := doProbe(req)
		if err != nil {
			failByProbeError(c, err, key)
			return
		}
		var payload struct {
			Data []struct {
				ID            string `json:"id"`
				Name          string `json:"name"`
				ContextWindow int    `json:"context_window"`
				MaxOutput     int    `json:"max_output_tokens"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(body), &payload); err != nil {
			fail(c, http.StatusBadGateway, CodeModelTimeout, "模型列表解析失败: "+truncate(err.Error(), 200))
			return
		}
		items := make([]modelInfo, 0, len(payload.Data))
		for _, m := range payload.Data {
			items = append(items, modelInfo{ID: m.ID, Name: m.Name, ContextWindow: m.ContextWindow, MaxOutput: m.MaxOutput})
		}
		ok(c, gin.H{"items": items, "current": all[store.KeyDeepSeekModel]})
	case "ollama":
		req, err := http.NewRequestWithContext(ctx, http.MethodGet,
			strings.TrimRight(all[store.KeyOllamaBaseURL], "/")+"/api/tags", nil)
		if err != nil {
			fail(c, http.StatusBadRequest, CodeModelConfig, "Ollama 地址非法: "+err.Error())
			return
		}
		body, err := doProbe(req)
		if err != nil {
			fail(c, http.StatusBadGateway, CodeModelTimeout, "连接失败: "+truncate(err.Error(), 300))
			return
		}
		var payload struct {
			Models []struct {
				Name string `json:"name"`
			} `json:"models"`
		}
		items := []modelInfo{}
		if err := json.Unmarshal([]byte(body), &payload); err == nil {
			for _, m := range payload.Models {
				items = append(items, modelInfo{ID: m.Name, Name: m.Name})
			}
		}
		ok(c, gin.H{"items": items, "current": all[store.KeyOllamaModel]})
	default:
		fail(c, http.StatusBadRequest, CodeModelConfig, "未知的模型提供方")
	}
}
