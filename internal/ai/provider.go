package ai

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"docgraph/internal/store"
)

// Error 是与模型交互的可分类错误，便于映射成前端可读提示。
type Error struct {
	Kind   string // auth | rate | server | network | timeout | badjson | config
	Status int
	Msg    string
}

func (e *Error) Error() string {
	if e.Status > 0 {
		return fmt.Sprintf("[%s] HTTP %d: %s", e.Kind, e.Status, e.Msg)
	}
	return fmt.Sprintf("[%s] %s", e.Kind, e.Msg)
}

func IsKind(err error, kind string) bool {
	var e *Error
	return errors.As(err, &e) && e.Kind == kind
}

// Result 是一次对话调用结果。
type Result struct {
	Content          string
	PromptTokens     int
	CompletionTokens int
	Model            string
}

// Client 兼容 OpenAI 协议的对话客户端（DeepSeek 与 Ollama 共用）。
type Client struct {
	Provider string
	BaseURL  string
	APIKey   string
	Model    string
	http     *http.Client
}

func NewClient(settings map[string]string) (*Client, error) {
	provider := settings[store.KeyProvider]
	c := &Client{
		Provider: provider,
		http:     &http.Client{Timeout: 300 * time.Second},
	}
	switch provider {
	case "deepseek":
		// 这里的 “deepseek” 实际是「云端 OpenAI 兼容」分支：任何 /v1/chat/completions 服务都能填进来，
		// 官方 DeepSeek、通义、智谱、豆包方舟、自建网关都走同一段代码。
		c.BaseURL = strings.TrimRight(settings[store.KeyDeepSeekBaseURL], "/")
		c.APIKey = settings[store.KeyDeepSeekAPIKey]
		c.Model = settings[store.KeyDeepSeekModel]
		// 只有官方端点强制要求 Key；自建网关/本地中转允许不校验 Key
		if c.APIKey == "" && strings.Contains(strings.ToLower(c.BaseURL), "deepseek.com") {
			return nil, &Error{Kind: "config", Msg: "尚未填写该服务的 API Key"}
		}
	case "ollama":
		base := strings.TrimRight(settings[store.KeyOllamaBaseURL], "/")
		// Ollama 的 OpenAI 兼容端点位于 /v1
		if !strings.HasSuffix(base, "/v1") {
			base += "/v1"
		}
		c.BaseURL = base
		c.Model = settings[store.KeyOllamaModel]
	default:
		return nil, &Error{Kind: "config", Msg: "未知的模型提供方: " + provider}
	}
	if c.BaseURL == "" || c.Model == "" {
		return nil, &Error{Kind: "config", Msg: "模型地址或模型名未配置"}
	}
	return c, nil
}