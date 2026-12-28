package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"docgraph/internal/store"
)

// maskSecret 只保留首尾各 4 位，中间打码。
func maskSecret(v string) string {
	if v == "" {
		return ""
	}
	r := []rune(v)
	if len(r) <= 8 {
		return "****"
	}
	return string(r[:4]) + "****" + string(r[len(r)-4:])
}

func (h *Handler) GetSettings(c *gin.Context) {
	all, err := h.App.Store.AllSettings()
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	out := gin.H{}
	for k, v := range all {
		if store.IsSecretKey(k) {
			out[k] = maskSecret(v)
			out[k+"_set"] = v != ""
			continue
		}
		out[k] = v
	}
	ok(c, out)
}

func (h *Handler) PutSettings(c *gin.Context) {
	var body map[string]string
	if err := c.ShouldBindJSON(&body); err != nil {
		fail(c, http.StatusBadRequest, CodeBadRequest, "请求体必须是字符串键值对")
		return
	}
	filtered := map[string]string{}
	for k, v := range body {
		// 掩码值视为不修改
		if store.IsSecretKey(k) && strings.Contains(v, "****") {
			continue
		}
		if !strings.HasPrefix(k, "model.") && !strings.HasPrefix(k, "deepseek.") && !strings.HasPrefix(k, "ollama.") {
			continue
		}
		filtered[k] = strings.TrimSpace(v)
	}
	if p, exist := filtered[store.KeyProvider]; exist && p != "deepseek" && p != "ollama" {
		fail(c, http.StatusBadRequest, CodeModelConfig, "模型提供方只能是 deepseek 或 ollama")
		return
	}
	if err := h.App.Store.SetSettings(filtered); err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	h.GetSettings(c)
}

// TestSettings 用当前配置发起一次真实探测请求，不做任何伪造结果。
func (h *Handler) TestSettings(c *gin.Context) {
	all, err := h.App.Store.AllSettings()
	if err != nil {
		fail(c, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
	defer cancel()

	switch all[store.KeyProvider] {
	case "deepseek":
		key := all[store.KeyDeepSeekAPIKey]
		base := strings.TrimRight(all[store.KeyDeepSeekBaseURL], "/")
		// 官方 DeepSeek 必须带 Key；自建网关/中转允许不校验 Key，这里就不拦
		if key == "" && strings.Contains(strings.ToLower(base), "deepseek.com") {
			fail(c, http.StatusBadRequest, CodeModelConfig, "尚未填写该服务的 API Key")
			return
		}
		url := base + "/models"
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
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
		// 只看 2xx 不够：把 chat/completions 的地址、任意网关首页、甚至 HTML 页面
		// 当 Base URL 时也会 200。这里要求响应里真有模型清单数组。
		ids, okShape := modelIDsFromList(body)
		if !okShape {
			fail(c, http.StatusBadGateway, CodeModelConfig,
				"该地址返回的不是模型列表（响应里没有 data/models 数组），请确认 Base URL 指向 OpenAI 兼容接口（一般以 /v1 结尾，DeepSeek 为根路径）。上游原文："+truncate(body, 240))
			return
		}
		msg := "连接成功，API Key 可用"
		if model := strings.TrimSpace(all[store.KeyDeepSeekModel]); model != "" && len(ids) > 0 && !containsStr(ids, model) {
			msg = fmt.Sprintf("连接成功，但模型清单里没有「%s」，请确认模型名是否正确（共 %d 个可用模型）", model, len(ids))
		}
		ok(c, gin.H{"ok": true, "message": msg, "detail": truncate(body, 400)})
	case "ollama":
		url := strings.TrimRight(all[store.KeyOllamaBaseURL], "/") + "/api/tags"
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			fail(c, http.StatusBadRequest, CodeModelConfig, "Ollama 地址非法: "+err.Error())
			return
		}
		body, err := doProbe(req)
		if err != nil {
			fail(c, http.StatusBadGateway, CodeModelTimeout, "连接失败："+err.Error()+netErrHint(err))
			return
		}
		ids, okShape := modelIDsFromList(body)
		if !okShape {
			fail(c, http.StatusBadGateway, CodeModelConfig,
				"该地址响应不像 Ollama 的 /api/tags（没有 models 数组），请确认地址是 Ollama 服务本身。上游原文："+truncate(body, 240))
			return
		}
		msg := fmt.Sprintf("连接成功，本机已拉取 %d 个模型", len(ids))
		if model := strings.TrimSpace(all[store.KeyOllamaModel]); model != "" && len(ids) > 0 && !containsStr(ids, model) {
			msg = fmt.Sprintf("连接成功，但本机没有模型「%s」，先执行 ollama pull %s", model, model)
		}
		ok(c, gin.H{"ok": true, "message": msg, "detail": truncate(body, 400)})
	default:
		fail(c, http.StatusBadRequest, CodeModelConfig, "未知的模型提供方")
	}
}

// modelIDsFromList 从 /models 或 /api/tags 的响应里取出模型 id 列表。
// 第二个返回值表示响应形状是否像「模型清单」——用来挡住 200 但内容不对的地址。
func modelIDsFromList(body string) ([]string, bool) {
	var raw map[string]any
	if err := json.Unmarshal([]byte(body), &raw); err != nil {
		return nil, false
	}
	pick := func(v any) ([]string, bool) {
		arr, ok := v.([]any)
		if !ok {
			return nil, false
		}
		out := make([]string, 0, len(arr))
		for _, item := range arr {
			switch m := item.(type) {
			case string:
				out = append(out, m)
			case map[string]any:
				for _, key := range []string{"id", "name", "model"} {
					if s, ok := m[key].(string); ok && s != "" {
						out = append(out, s)
						break
					}
				}
			}
		}
		return out, true
	}
	if ids, ok := pick(raw["data"]); ok {
		return ids, true
	}
	if ids, ok := pick(raw["models"]); ok {
		return ids, true
	}
	return nil, false
}

func containsStr(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}

// statusError 携带上游 HTTP 状态码，便于把 401/404/429 映射成不同的业务码。
type statusError struct {
	Code int
	Body string
}

func (e *statusError) Error() string {
	return fmt.Sprintf("HTTP %d: %s", e.Code, e.Body)
}

func failByProbeError(c *gin.Context, err error, key string) {
	var se *statusError
	if errors.As(err, &se) {
		masked := maskSecret(key)
		switch se.Code {
		case http.StatusUnauthorized, http.StatusForbidden:
			fail(c, http.StatusBadGateway, CodeModelAuth,
				fmt.Sprintf("API Key 无效或已失效（%s）。请确认 Key 复制完整、未过期，且账户有余额与对应模型的权限。上游原文：%s", masked, truncate(se.Body, 300)))
			return
		case http.StatusNotFound:
			fail(c, http.StatusBadGateway, CodeModelConfig, "Base URL 不正确（404）："+truncate(se.Body, 300))
			return
		case http.StatusTooManyRequests:
			fail(c, http.StatusBadGateway, CodeModelTimeout, "请求被限流（429），请稍后重试："+truncate(se.Body, 300))
			return
		case http.StatusPaymentRequired:
			fail(c, http.StatusBadGateway, CodeModelAuth, "账户余额不足（402），请先在对应服务商的控制台充值。上游原文："+truncate(se.Body, 300))
			return
		}
		if se.Code >= 500 {
			fail(c, http.StatusBadGateway, CodeModelTimeout, fmt.Sprintf("模型服务端错误（HTTP %d），稍后重试：%s", se.Code, truncate(se.Body, 300)))
			return
		}
	}
	fail(c, http.StatusBadGateway, CodeModelTimeout, "连接失败："+err.Error()+netErrHint(err))
}

func truncate(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// doProbe 执行探测请求，非 2xx 返回带状态码的错误。
// 网络抖动（EOF、连接被重置、握手被中断）会重试两次，避免一次抖动就报「连接失败」。
func doProbe(req *http.Request) (string, error) {
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Duration(attempt) * 600 * time.Millisecond)
		}
		resp, err := http.DefaultClient.Do(req.Clone(req.Context()))
		if err != nil {
			lastErr = err
			if !isTransientNetErr(err) {
				return "", err
			}
			continue
		}
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		body := strings.TrimSpace(string(b))
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return "", &statusError{Code: resp.StatusCode, Body: body}
		}
		return body, nil
	}
	return "", lastErr
}

// isTransientNetErr 判断是否属于「重试一次可能就好」的网络层错误。
func isTransientNetErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return true
	}
	txt := strings.ToLower(err.Error())
	for _, s := range []string{"eof", "connection reset", "connection refused", "broken pipe", "handshake", "server closed idle", "use of closed network connection"} {
		if strings.Contains(txt, s) {
			return true
		}
	}
	return false
}

// netErrHint 给网络层错误补一句人话，讲清楚"为什么连不上、接下来怎么办"。
func netErrHint(err error) string {
	txt := strings.ToLower(err.Error())
	switch {
	case strings.Contains(txt, "eof"), strings.Contains(txt, "connection reset"), strings.Contains(txt, "handshake"):
		return "（TLS 握手或传输被中途断开，通常是网络抖动、代理/防火墙干扰或线路不稳。已自动重试 3 次仍失败：请稍后再点一次，或换网络 / 关掉再打开代理后重试）"
	case strings.Contains(txt, "timeout"), strings.Contains(txt, "deadline exceeded"):
		return "（请求超时，检查网络是否可达 api.deepseek.com，或系统代理是否拦截）"
	case strings.Contains(txt, "no such host"), strings.Contains(txt, "dns"):
		return "（域名解析失败，检查 DNS 或代理设置）"
	case strings.Contains(txt, "certificate"), strings.Contains(txt, "x509"):
		return "（证书校验失败，多为公司网络做了 HTTPS 解密，需要导入其根证书或换网络）"
	}
	return ""
}
