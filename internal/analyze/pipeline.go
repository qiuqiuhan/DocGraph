package analyze

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"docgraph/internal/ai"
	"docgraph/internal/store"
)

type Stats struct {
	PromptTokens     int
	CompletionTokens int
	Elapsed          time.Duration
	Model            string
	Calls            int
}

type Pipeline struct {
	Client     *ai.Client
	Chunks     []store.Chunk
	OnProgress func(pct int, stage string)
	Log        func(format string, args ...any)
}

func (p *Pipeline) progress(pct int, stage string) {
	if p.OnProgress != nil {
		p.OnProgress(pct, stage)
	}
}

func (p *Pipeline) logf(format string, args ...any) {
	if p.Log != nil {
		p.Log(format, args...)
	}
}

// Run 依次执行画像 → 角色 → 功能 → 流程 → 状态 → 字段 → 问题，最后做一致性修复。
func (p *Pipeline) Run(ctx context.Context) (ext *Extraction, stats Stats, err error) {
	start := time.Now()
	defer func() { stats.Elapsed = time.Since(start) }()

	if len(p.Chunks) == 0 {
		return nil, stats, errors.New("文档没有可用切片")
	}

	// S0 画像
	p.progress(5, "profiling")
	var profile profileResult
	sys, usr := profilePrompt(p.Chunks)
	if err := p.askJSON(ctx, "画像", sys, usr, 2000, &profile, &stats); err != nil {
		return nil, stats, err
	}
	profileText := fmt.Sprintf("标题：%s\n摘要：%s\n角色线索：%s\n流程线索：%s\n实体线索：%s",
		profile.Title, profile.Summary, joinHints(roleHintNames(profile)), joinHints(processHintNames(profile)), joinHints(entityHintNames(profile)))

	ext = &Extraction{SchemaVersion: "1.1"}
	ext.Doc.Title = strings.TrimSpace(profile.Title)
	ext.Doc.Summary = strings.TrimSpace(profile.Summary)
	total := 0
	for _, c := range p.Chunks {
		total += len([]rune(c.Content))
	}
	ext.Doc.CharCount = total
	if ext.Doc.Title == "" {
		ext.Doc.Title = firstChunkTitle(p.Chunks)
	}

	// S1 角色
	p.progress(15, "roles")
	var roles rolesResult
	sys, usr = rolesPrompt(p.Chunks, profileText)
	if err := p.askJSON(ctx, "角色", sys, usr, 3000, &roles, &stats); err != nil {
		return nil, stats, err
	}
	ext.Roles = roles.Roles

	// S2 功能
	p.progress(35, "features")
	var feats featuresResult
	sys, usr = featuresPrompt(p.Chunks, profileText)
	if err := p.askJSON(ctx, "功能", sys, usr, 6000, &feats, &stats); err != nil {
		return nil, stats, err
	}
	ext.Features = feats.Features

	// S3 流程
	p.progress(60, "processes")
	hints := buildHints(ext)
	var procs processesResult
	sys, usr = processesPrompt(p.Chunks, profileText, hints)
	if err := p.askJSON(ctx, "流程", sys, usr, 8000, &procs, &stats); err != nil {
		return nil, stats, err
	}
	ext.Processes = procs.Processes

	// S4 状态
	p.progress(75, "states")
	var states statesResult
	sys, usr = statesPrompt(p.Chunks, profileText, hints)
	if err := p.askJSON(ctx, "状态", sys, usr, 6000, &states, &stats); err != nil {
		return nil, stats, err
	}
	ext.States = states.States

	// S5 字段
	p.progress(88, "fields")
	var fields fieldsResult
	sys, usr = fieldsPrompt(p.Chunks, profileText)
	if err := p.askJSON(ctx, "字段", sys, usr, 6000, &fields, &stats); err != nil {
		return nil, stats, err
	}
	ext.Fields = fields.Fields

	// S6 问题
	p.progress(94, "issues")
	var issues issuesResult
	sys, usr = issuesPrompt(p.Chunks, summaryForIssues(ext))
	if err := p.askJSON(ctx, "问题", sys, usr, 4000, &issues, &stats); err != nil {
		// 问题阶段失败不阻断整份结果，但要如实记录
		p.logf("问题阶段失败，跳过: %v", err)
		ext.Issues = []Issue{}
	} else {
		ext.Issues = issues.Issues
	}

	// 一致性修复
	allowed := map[string]bool{}
	for _, c := range p.Chunks {
		allowed[c.ChunkID] = true
	}
	ext.RepairReport = Repair(ext, allowed)
	if len(ext.RepairReport) > 0 {
		p.logf("修复记录: %s", strings.Join(ext.RepairReport, "; "))
	}
	p.progress(96, "repairing")
	return ext, stats, nil
}

// askJSON 调用模型并解析 JSON，失败时把错误回喂重试（最多 3 次）。
func (p *Pipeline) askJSON(ctx context.Context, label, system, user string, maxTokens int, out any, stats *Stats) error {
	var lastErr error
	cur := user
	for attempt := 1; attempt <= 3; attempt++ {
		res, err := p.Client.Chat(ctx, system, cur, maxTokens)
		if err != nil {
			lastErr = err
			// 程序正在退出时不再重试：否则 Shutdown 会被退避等待拖住好几秒
			if ctx.Err() != nil {
				return fmt.Errorf("%s阶段已取消: %w", label, ctx.Err())
			}
			if !retryable(err) || attempt == 3 {
				return fmt.Errorf("%s阶段失败: %w", label, err)
			}
			p.logf("%s阶段第 %d 次调用失败，重试: %v", label, attempt, err)
			// 退避等待也要能被退出打断
			select {
			case <-ctx.Done():
				return fmt.Errorf("%s阶段已取消: %w", label, ctx.Err())
			case <-time.After(time.Duration(attempt) * 2 * time.Second):
			}
			continue
		}
		stats.PromptTokens += res.PromptTokens
		stats.CompletionTokens += res.CompletionTokens
		stats.Model = res.Model
		stats.Calls++

		payload, err := extractJSONObject(res.Content)
		if err != nil {
			lastErr = err
			cur = user + "\n\n【上一次输出无法解析为 JSON】" + err.Error() + "\n请只输出一个 JSON 对象，不要代码块标记或解释文字。"
			p.logf("%s阶段 JSON 解析失败，重试: %v", label, err)
			continue
		}
		if err := json.Unmarshal(payload, out); err != nil {
			lastErr = err
			cur = user + "\n\n【上一次输出结构不符合要求】" + err.Error() + "\n请严格按给定的字段名与类型输出。"
			p.logf("%s阶段结构不匹配，重试: %v", label, err)
			continue
		}
		return nil
	}
	return fmt.Errorf("%s阶段失败: %w", label, lastErr)
}

func retryable(err error) bool {
	return ai.IsKind(err, "network") || ai.IsKind(err, "timeout") ||
		ai.IsKind(err, "rate") || ai.IsKind(err, "server") || ai.IsKind(err, "badjson")
}

// extractJSONObject 容忍模型输出包裹了代码块或前后缀文字。
func extractJSONObject(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(s, "\ufeff")
	if i := strings.Index(s, "```"); i >= 0 {
		s = s[i+3:]
		s = strings.TrimPrefix(s, "json")
		s = strings.TrimPrefix(s, "JSON")
		if j := strings.Index(s, "```"); j >= 0 {
			s = s[:j]
		}
	}
	start := strings.Index(s, "{")
	end := strings.LastIndex(s, "}")
	if start < 0 || end < 0 || end <= start {
		return nil, errors.New("输出中找不到完整的 JSON 对象")
	}
	body := s[start : end+1]
	if !json.Valid([]byte(body)) {
		return nil, errors.New("JSON 结构不完整（可能被截断）")
	}
	return []byte(body), nil
}

func buildHints(e *Extraction) string {
	var b strings.Builder
	if len(e.Roles) > 0 {
		b.WriteString("角色：")
		for i, r := range e.Roles {
			if i > 0 {
				b.WriteString("、")
			}
			b.WriteString(r.ID + " " + r.Name)
		}
		b.WriteString("\n")
	}
	if len(e.Features) > 0 {
		b.WriteString("功能（节选）：")
		max := len(e.Features)
		if max > 20 {
			max = 20
		}
		for i := 0; i < max; i++ {
			if i > 0 {
				b.WriteString("、")
			}
			b.WriteString(e.Features[i].ID + " " + e.Features[i].Name)
		}
		b.WriteString("\n")
	}
	return b.String()
}

func summaryForIssues(e *Extraction) string {
	type brief struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Parent  string `json:"parent,omitempty"`
		Entity  string `json:"entity,omitempty"`
		Detail  string `json:"detail,omitempty"`
	}
	out := map[string]any{}
	features := make([]brief, 0, len(e.Features))
	for _, f := range e.Features {
		parent := ""
		if f.ParentID != nil {
			parent = *f.ParentID
		}
		features = append(features, brief{ID: f.ID, Name: f.Name, Parent: parent, Detail: truncateRunes(f.Description, 60)})
	}
	fields := make([]brief, 0, len(e.Fields))
	for _, f := range e.Fields {
		req := "未说明"
		if f.Required != nil {
			if *f.Required {
				req = "必填"
			} else {
				req = "选填"
			}
		}
		fields = append(fields, brief{ID: f.ID, Name: f.Name, Entity: f.Entity, Detail: req + " " + f.Constraints})
	}
	processes := make([]brief, 0, len(e.Processes))
	for _, p := range e.Processes {
		processes = append(processes, brief{ID: p.ID, Name: p.Name, Detail: fmt.Sprintf("%d 个节点", len(p.Nodes))})
	}
	out["features"] = features
	out["fields"] = fields
	out["processes"] = processes
	b, err := json.Marshal(out)
	if err != nil {
		return ""
	}
	return truncateRunes(string(b), 12000)
}

func roleHintNames(p profileResult) []string {
	out := make([]string, 0, len(p.RoleHints))
	for _, r := range p.RoleHints {
		out = append(out, r.Name)
	}
	return out
}

func processHintNames(p profileResult) []string {
	out := make([]string, 0, len(p.ProcessHints))
	for _, r := range p.ProcessHints {
		out = append(out, r.Name)
	}
	return out
}

func entityHintNames(p profileResult) []string {
	out := make([]string, 0, len(p.EntityHints))
	for _, r := range p.EntityHints {
		out = append(out, r.Name)
	}
	return out
}

func joinHints(list []string) string {
	if len(list) == 0 {
		return "无"
	}
	return strings.Join(list, "、")
}