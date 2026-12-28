package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
)

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatRequest struct {
	Model          string        `json:"model"`
	Messages       []chatMessage `json:"messages"`
	Temperature    float64       `json:"temperature"`
	MaxTokens      int           `json:"max_tokens,omitempty"`
	ResponseFormat any           `json:"response_format,omitempty"`
	Stream         bool          `json:"stream"`
}

type chatResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

// Chat 发起一次 JSON 模式对话。不做任何结果伪造，失败即返回错误。
func (c *Client) Chat(ctx context.Context, system, user string, maxTokens int) (*Result, error) {
	// 绝大多数 OpenAI 兼容服务支持 response_format=json_object，但少数网关/模型会直接 400。
	// 这类报错时去掉该字段重试一次，避免「换个供应商就用不了」。
	for attempt := 0; ; attempt++ {
		res, err, retryable := c.chatOnce(ctx, system, user, maxTokens, attempt == 0)
		if retryable && attempt == 0 {
			continue
		}
		return res, err
	}
}

func (c *Client) chatOnce(ctx context.Context, system, user string, maxTokens int, useJSON bool) (*Result, error, bool) {
	body := chatRequest{
		Model: c.Model,
		Messages: []chatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		},
		Temperature:    0,
		MaxTokens:      maxTokens,
		ResponseFormat: map[string]string{"type": "json_object"},
		Stream:         false,
	}
	if !useJSON {
		body.ResponseFormat = nil
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, &Error{Kind: "config", Msg: err.Error()}, false
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/chat/completions", bytes.NewReader(raw))
	if err != nil {
		return nil, &Error{Kind: "config", Msg: err.Error()}, false
	}
	req.Header.Set("Content-Type", "application/json")
	if c.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		if isTimeout(err) {
			return nil, &Error{Kind: "timeout", Msg: "请求模型超时"}, false
		}
		return nil, &Error{Kind: "network", Msg: err.Error()}, false
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		text := string(payload)
		if useJSON && resp.StatusCode == http.StatusBadRequest && strings.Contains(text, "response_format") {
			return nil, nil, true
		}
		kind := "server"
		switch {
		case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
			kind = "auth"
		case resp.StatusCode == http.StatusTooManyRequests:
			kind = "rate"
		case resp.StatusCode == http.StatusPaymentRequired:
			kind = "auth"
		}
		return nil, &Error{Kind: kind, Status: resp.StatusCode, Msg: truncate(text, 500)}, false
	}

	var parsed chatResponse
	if err := json.Unmarshal(payload, &parsed); err != nil {
		return nil, &Error{Kind: "badjson", Msg: "模型响应不是合法 JSON: " + truncate(err.Error(), 200)}, false
	}
	if len(parsed.Choices) == 0 {
		return nil, &Error{Kind: "badjson", Msg: "模型返回空 choices: " + truncate(string(payload), 300)}, false
	}

	return &Result{
		Content:          parsed.Choices[0].Message.Content,
		PromptTokens:     parsed.Usage.PromptTokens,
		CompletionTokens: parsed.Usage.CompletionTokens,
		Model:            parsed.Model,
	}, nil, false
}

func isTimeout(err error) bool {
	if ne, ok := err.(net.Error); ok && ne.Timeout() {
		return true
	}
	return strings.Contains(err.Error(), "context deadline exceeded") || strings.Contains(err.Error(), "Client.Timeout")
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}