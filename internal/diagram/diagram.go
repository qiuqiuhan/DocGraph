package diagram

import (
	"fmt"
	"strings"

	"docgraph/internal/analyze"
)

type Diagram struct {
	Type       string
	Key        string
	Title      string
	Source     string
	NodeMap    map[string]string // mermaidId -> 业务 id
	OrderIndex int
}

// mermaidID 把业务 id 的连字符换成下划线：Mermaid 对 id 中的 '-' 在部分版本会误判。
func mermaidID(businessID string) string {
	return strings.ReplaceAll(businessID, "-", "_")
}

// 状态机里 Mermaid 用了保留字时加前缀已足够，这里只做统一转义。
func escapeLabel(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "（未命名）"
	}
	replacer := strings.NewReplacer(
		`"`, `'`,
		"\n", "<br/>",
		"\r", "",
		";", "；",
		"#", "＃",
		"%", "％",
		"`", "'",
	)
	s = replacer.Replace(s)
	r := []rune(s)
	if len(r) > 60 {
		s = string(r[:60]) + "…"
	}
	return s
}

func shapeOf(nodeType, label string) string {
	switch nodeType {
	case "start", "end":
		return fmt.Sprintf(`(["%s"])`, label)
	case "decision":
		return fmt.Sprintf(`{"%s"}`, label)
	case "io":
		return fmt.Sprintf(`[/"%s"/]`, label)
	case "parallel":
		return fmt.Sprintf(`[["%s"]]`, label)
	default:
		return fmt.Sprintf(`["%s"]`, label)
	}
}

func classOf(nodeType string) string {
	switch nodeType {
	case "start":
		return "startNode"
	case "end":
		return "endNode"
	case "decision":
		return "decisionNode"
	case "io":
		return "ioNode"
	case "parallel":
		return "parallelNode"
	default:
		return "taskNode"
	}
}

const classDefs = `  classDef startNode fill:#E8F5E9,stroke:#2E7D32,color:#1B5E20
  classDef endNode fill:#FFEBEE,stroke:#C62828,color:#8E1B1B
  classDef decisionNode fill:#FFF8E1,stroke:#F9A825,color:#6D4C00
  classDef taskNode fill:#FFFFFF,stroke:#546E7A,color:#263238
  classDef ioNode fill:#E3F2FD,stroke:#1565C0,color:#0D47A1
  classDef parallelNode fill:#F3E5F5,stroke:#6A1B9A,color:#4A148C`

// BuildAll 生成的图顺序：流程图（主流程优先）→ 功能结构图 → 状态图。
func BuildAll(e *analyze.Extraction) ([]Diagram, []string) {
	var out []Diagram
	var warnings []string

	// 流程图
	main := make([]analyze.Process, 0)
	subs := make([]analyze.Process, 0)
	for _, p := range e.Processes {
		if p.Kind == "main" {
			main = append(main, p)
		} else {
			subs = append(subs, p)
		}
	}
	ordered := append(main, subs...)
	for i, p := range ordered {
		d, warn := flowchart(p)
		if warn != "" {
			warnings = append(warnings, warn)
		}
		d.OrderIndex = i
		out = append(out, d)
	}

	// 功能结构图
	if len(e.Features) > 0 {
		d, warn := featureTree(e)
		if warn != "" {
			warnings = append(warnings, warn)
		}
		d.OrderIndex = len(ordered)
		out = append(out, d)
	}

	// 状态图
	for i, sm := range e.States {
		d := stateDiagram(sm)
		d.OrderIndex = len(ordered) + 1 + i
		out = append(out, d)
	}

	return out, warnings
}

func flowchart(p analyze.Process) (Diagram, string) {
	var b strings.Builder
	b.WriteString("flowchart TD\n")

	const maxNodes = 200
	warn := ""
	nodes := p.Nodes
	if len(nodes) > maxNodes {
		nodes = nodes[:maxNodes]
		warn = fmt.Sprintf("流程「%s」节点超过 %d 个，图内只渲染前 %d 个", p.Name, maxNodes, maxNodes)
	}

	nodeMap := map[string]string{}
	valid := map[string]bool{}
	for _, n := range nodes {
		mid := mermaidID(n.ID)
		nodeMap[mid] = n.ID
		valid[n.ID] = true
		fmt.Fprintf(&b, "  %s%s:::%s\n", mid, shapeOf(n.Type, escapeLabel(n.Name)), classOf(n.Type))
	}
	for _, ed := range p.Edges {
		if !valid[ed.From] || !valid[ed.To] {
			continue
		}
		label := escapeLabel(ed.Label)
		if strings.TrimSpace(ed.Label) == "" {
			fmt.Fprintf(&b, "  %s --> %s\n", mermaidID(ed.From), mermaidID(ed.To))
		} else {
			fmt.Fprintf(&b, "  %s -->|\"%s\"| %s\n", mermaidID(ed.From), label, mermaidID(ed.To))
		}
	}
	b.WriteString(classDefs)

	key := "process:" + p.ID
	return Diagram{
		Type:    "flowchart",
		Key:     key,
		Title:   p.Name,
		Source:  b.String(),
		NodeMap: nodeMap,
	}, warn
}

func featureTree(e *analyze.Extraction) (Diagram, string) {
	var b strings.Builder
	b.WriteString("flowchart TD\n")

	rootID := "F_00"
	rootLabel := e.Doc.Title
	if strings.TrimSpace(rootLabel) == "" {
		rootLabel = "需求结构"
	}
	fmt.Fprintf(&b, "  %s[\"%s\"]:::%s\n", rootID, escapeLabel(rootLabel), "rootNode")

	const maxFeatures = 300
	features := e.Features
	warn := ""
	if len(features) > maxFeatures {
		features = features[:maxFeatures]
		warn = fmt.Sprintf("功能点超过 %d 个，图内只渲染前 %d 个", maxFeatures, maxFeatures)
	}

	nodeMap := map[string]string{}
	present := map[string]bool{}
	// 根节点代表整份文档：把它也映射进 nodeMap，前端点根框时才查得到业务对象（DOC）
	nodeMap[rootID] = "DOC"
	for _, f := range features {
		mid := mermaidID(f.ID)
		nodeMap[mid] = f.ID
		present[f.ID] = true
		fmt.Fprintf(&b, "  %s[\"%s\"]:::%s\n", mid, escapeLabel(f.Name), "leafNode")
	}
	for _, f := range features {
		parent := rootID
		if f.ParentID != nil && present[*f.ParentID] {
			parent = mermaidID(*f.ParentID)
		}
		fmt.Fprintf(&b, "  %s --> %s\n", parent, mermaidID(f.ID))
	}
	b.WriteString("  classDef rootNode fill:#1E3A8A,color:#FFFFFF,stroke:#16306F\n")
	b.WriteString("  classDef leafNode fill:#FFFFFF,stroke:#94A3B8,color:#1A2233\n")

	return Diagram{
		Type:    "feature_tree",
		Key:     "tree",
		Title:   "功能结构图",
		Source:  b.String(),
		NodeMap: nodeMap,
	}, warn
}

func stateDiagram(sm analyze.StateMachine) Diagram {
	var b strings.Builder
	b.WriteString("stateDiagram-v2\n")

	nodeMap := map[string]string{}
	var initial *analyze.StateNode
	finals := map[string]bool{}

	for i := range sm.States {
		st := &sm.States[i]
		mid := mermaidID(st.ID)
		nodeMap[mid] = st.ID
		fmt.Fprintf(&b, "  %s : %s\n", mid, escapeLabel(st.Name))
		if st.IsInitial {
			initial = st
		}
		if st.IsFinal {
			finals[st.ID] = true
		}
	}
	if initial != nil {
		fmt.Fprintf(&b, "  [*] --> %s\n", mermaidID(initial.ID))
	}
	for _, tr := range sm.Transitions {
		label := strings.TrimSpace(tr.Event)
		if label == "" {
			label = "触发"
		}
		// 守卫条件（guard）是「什么条件下才允许这次迁移」的关键信息，
		// 之前只在结构化数据里、图上看不到；这里拼到边标签上：事件 [守卫]
		if g := strings.TrimSpace(tr.Guard); g != "" {
			label += " [" + g + "]"
		}
		fmt.Fprintf(&b, "  %s --> %s : %s\n", mermaidID(tr.From), mermaidID(tr.To), escapeLabel(label))
	}
	for _, st := range sm.States {
		if st.IsFinal {
			fmt.Fprintf(&b, "  %s --> [*]\n", mermaidID(st.ID))
		}
	}

	return Diagram{
		Type:    "state_diagram",
		Key:     "state:" + sm.ID,
		Title:   sm.Entity + " 状态图",
		Source:  b.String(),
		NodeMap: nodeMap,
	}
}