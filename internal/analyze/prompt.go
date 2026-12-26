package analyze

import (
	"fmt"
	"strings"

	"docgraph/internal/store"
)

const promptVersion = "v1.1.0"

// baseRules 是所有阶段共享的硬约束。
func baseRules(idRules string) string {
	return fmt.Sprintf(`你是需求文档结构化提取器，服务于本地需求分析工具。
硬性规则：
1. 只输出一个 JSON 对象，不要 markdown 代码块标记，不要任何解释性文字。
2. 节点 id 必须符合规则：%s
3. evidence 只能从用户消息里给出的 chunk_id 列表中选择，不能编造或修改编号。
4. 原文没有明确写的内容，字段留空字符串或 null，不要自行推断编造。宁可少提取，也不要错误提取。
5. 所有名称、描述使用原文的中文表述，不要翻译成英文。`, idRules)
}

// renderChunks 把切片渲染成模型可读的带引用块文本。
func renderChunks(chunks []store.Chunk, limit int) string {
	var b strings.Builder
	total := 0
	for _, c := range chunks {
		section := "未分章"
		if c.SectionPath != nil && *c.SectionPath != "" {
			section = *c.SectionPath
		}
		page := ""
		if c.PageNo != nil {
			page = fmt.Sprintf(" | P%d", *c.PageNo)
		}
		line := fmt.Sprintf("[%s | %s%s] %s", c.ChunkID, section, page, c.Content)
		if limit > 0 && total+len(line) > limit {
			break
		}
		b.WriteString(line)
		b.WriteString("\n\n")
		total += len(line) + 2
	}
	return b.String()
}

func chunkIDList(chunks []store.Chunk) string {
	ids := make([]string, 0, len(chunks))
	for _, c := range chunks {
		ids = append(ids, c.ChunkID)
	}
	return strings.Join(ids, ", ")
}

// outline 只用标题切片，给画像阶段做低成本输入。
func outline(chunks []store.Chunk) string {
	var b strings.Builder
	for _, c := range chunks {
		if c.Level > 0 {
			b.WriteString(strings.Repeat("  ", c.Level-1))
			b.WriteString("- ")
			b.WriteString(c.Content)
			b.WriteString("\n")
		}
	}
	if b.Len() == 0 {
		// 没有标题时退回前几片正文
		for i, c := range chunks {
			if i >= 3 {
				break
			}
			b.WriteString("- ")
			b.WriteString(truncateRunes(c.Content, 120))
			b.WriteString("\n")
		}
	}
	return b.String()
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

func profilePrompt(chunks []store.Chunk) (string, string) {
	system := baseRules("不适用（本阶段不产出带 id 的节点）") + `

本阶段任务：通读文档，给出文档画像与后续提取的锚点。
输出 JSON 结构：
{"title":"文档标题","summary":"一段不超过 150 字的摘要",
 "role_hints":[{"name":"角色名"}],
 "process_hints":[{"name":"流程名","kind":"main"}],
 "entity_hints":[{"name":"有状态的实体名"}]}
约束：process_hints 最多 6 个，按重要性排序，第一个是主流程（kind 固定 main，其余 sub）；entity_hints 最多 3 个。`

	user := fmt.Sprintf("文档标题线索：%s\n\n章节大纲：\n%s\n\n正文前几节节选：\n%s",
		firstChunkTitle(chunks), outline(chunks), renderChunks(chunks, 4000))
	return system, user
}

func firstChunkTitle(chunks []store.Chunk) string {
	for _, c := range chunks {
		if c.Level > 0 {
			return c.Content
		}
	}
	if len(chunks) > 0 {
		return truncateRunes(chunks[0].Content, 40)
	}
	return "未命名文档"
}

func rolesPrompt(chunks []store.Chunk, profile string) (string, string) {
	system := baseRules("角色 id 形如 R-01、R-02，两位数字从 01 开始连续编号") + `

本阶段任务：提取系统中的用户角色及其职责。
输出 JSON 结构：
{"roles":[{"id":"R-01","name":"角色名","responsibility":"职责一句话","permissions":["权限点"],"evidence":["c-000012"],"confidence":"high"}]}
约束：只提取原文明确提到的角色，不要把"用户""系统"这类泛指当作角色；confidence 取 high/medium/low。`

	user := fmt.Sprintf("文档画像：%s\n\n可引用的 chunk_id 列表：%s\n\n正文：\n%s",
		profile, chunkIDList(chunks), renderChunks(chunks, 0))
	return system, user
}

func featuresPrompt(chunks []store.Chunk, profile string) (string, string) {
	system := baseRules("功能 id 形如 F-01（一级）、F-01-02（二级）、F-01-02-03（三级），最多三层") + `

本阶段任务：提取模块与子功能的树状结构。
输出 JSON 结构：
{"features":[{"id":"F-01","parent_id":null,"name":"模块名","description":"","priority":"must|should|could 或空","evidence":["c-000020"],"confidence":"high"}]}
约束：parent_id 必须引用本数组中已出现的 id，一级模块的 parent_id 用 null；同级节点按原文顺序编号。`

	user := fmt.Sprintf("文档画像：%s\n\n可引用的 chunk_id 列表：%s\n\n正文：\n%s",
		profile, chunkIDList(chunks), renderChunks(chunks, 0))
	return system, user
}

func processesPrompt(chunks []store.Chunk, profile, hints string) (string, string) {
	system := baseRules("流程 id 形如 P-01；节点 id 形如 P-01-N01；边不需要 id") + `

本阶段任务：提取业务流程的节点与流转关系。
输出 JSON 结构：
{"processes":[{"id":"P-01","name":"流程名","kind":"main","trigger":"触发条件",
 "nodes":[{"id":"P-01-N01","type":"start","name":"节点文字","actor_role_ids":["R-01"],"feature_id":"F-01","evidence":["c-000031"],"confidence":"high"}],
 "edges":[{"from":"P-01-N01","to":"P-01-N02","label":"条件文字","kind":"normal"}]}]}
约束：
- type 只能取 start|end|task|decision|io|parallel；每个流程必须恰好有一个 start 和一个 end。
- 每个流程节点数不超过 20 个，优先覆盖主干与关键分支，不要穷举细节。
- edges 的 from/to 必须是本流程 nodes 里出现过的 id。
- actor_role_ids 只能引用用户消息中给出的角色 id，没有就留空数组。`

	hintsBlock := ""
	if hints != "" {
		hintsBlock = "\n\n已提取的锚点（可引用）：\n" + hints
	}
	user := fmt.Sprintf("文档画像：%s%s\n\n可引用的 chunk_id 列表：%s\n\n正文：\n%s",
		profile, hintsBlock, chunkIDList(chunks), renderChunks(chunks, 0))
	return system, user
}

func statesPrompt(chunks []store.Chunk, profile, hints string) (string, string) {
	system := baseRules("状态机 id 形如 S-01；状态 id 形如 S-01-ST01；流转 id 形如 S-01-TR01") + `

本阶段任务：提取核心实体的状态集合与触发流转的事件。
输出 JSON 结构：
{"states":[{"id":"S-01","entity":"实体名",
 "states":[{"id":"S-01-ST01","name":"状态名","is_initial":true,"is_final":false,"evidence":["c-000040"]}],
 "transitions":[{"id":"S-01-TR01","from":"S-01-ST01","to":"S-01-ST02","event":"触发事件","guard":"","evidence":[]}],
 "evidence":[]}]}
约束：每个状态机必须有且仅有一个 is_initial=true 的状态；transitions 的 from/to 必须引用本状态机内的状态 id；最多 3 个状态机。`

	hintsBlock := ""
	if hints != "" {
		hintsBlock = "\n\n已提取的锚点（可引用）：\n" + hints
	}
	user := fmt.Sprintf("文档画像：%s%s\n\n可引用的 chunk_id 列表：%s\n\n正文：\n%s",
		profile, hintsBlock, chunkIDList(chunks), renderChunks(chunks, 0))
	return system, user
}

func fieldsPrompt(chunks []store.Chunk, profile string) (string, string) {
	system := baseRules("字段 id 形如 FD-01，两位数字连续编号") + `

本阶段任务：提取关键表单/数据结构的核心字段及约束。
输出 JSON 结构：
{"fields":[{"id":"FD-01","entity":"所属表单或实体","name":"字段名","type":"string|number|date|datetime|enum|bool|object|array","required":true,"constraints":"长度或范围等原文约束","enum_values":[],"evidence":["c-000050"],"confidence":"high"}]}
约束：required 原文没写就填 null，不要猜；表格里被平铺的字段也要提取。`

	user := fmt.Sprintf("文档画像：%s\n\n可引用的 chunk_id 列表：%s\n\n正文：\n%s",
		profile, chunkIDList(chunks), renderChunks(chunks, 0))
	return system, user
}

func issuesPrompt(chunks []store.Chunk, structuredSummary string) (string, string) {
	system := baseRules("问题 id 形如 I-01，两位数字连续编号") + `

本阶段任务：找出文档中的逻辑冲突、边界缺失、描述模糊、前后不一致。
输出 JSON 结构：
{"issues":[{"id":"I-01","type":"conflict|missing|ambiguity|inconsistent","severity":"high|medium|low","title":"一句话概括","detail":"矛盾点与影响","related_element_ids":["F-01"],"evidence":["c-000060"]}]}
约束：
- 只针对原文确有的问题，不要泛泛而谈"建议补充文档"。
- 每个问题必须能指向具体证据切片，evidence 不能为空。
- 最多 15 条，按 severity 从高到低排序。`

	user := fmt.Sprintf("已提取的结构化要素（供你查找前后矛盾）：\n%s\n\n可引用的 chunk_id 列表：%s\n\n原文：\n%s",
		structuredSummary, chunkIDList(chunks), renderChunks(chunks, 0))
	return system, user
}