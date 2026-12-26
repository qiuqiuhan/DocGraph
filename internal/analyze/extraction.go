package analyze

// 以下结构严格对应 docs/01-技术方案-V1.1.md §3.2 的字段定义。

type DocInfo struct {
	Title     string `json:"title"`
	Summary   string `json:"summary"`
	CharCount int    `json:"char_count"`
}

type Role struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Responsibility string   `json:"responsibility"`
	Permissions    []string `json:"permissions"`
	Evidence       []string `json:"evidence"`
	Confidence     string   `json:"confidence"`
}

type Feature struct {
	ID          string   `json:"id"`
	ParentID    *string  `json:"parent_id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Priority    string   `json:"priority"`
	Evidence    []string `json:"evidence"`
	Confidence  string   `json:"confidence"`
}

type ProcessNode struct {
	ID           string   `json:"id"`
	Type         string   `json:"type"` // start|end|task|decision|io|parallel
	Name         string   `json:"name"`
	ActorRoleIDs []string `json:"actor_role_ids"`
	FeatureID    string   `json:"feature_id"`
	Evidence     []string `json:"evidence"`
	Confidence   string   `json:"confidence"`
}

type ProcessEdge struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label"`
	Kind  string `json:"kind"` // normal|branch|exception
}

type Process struct {
	ID      string        `json:"id"`
	Name    string        `json:"name"`
	Kind    string        `json:"kind"` // main|sub
	Trigger string        `json:"trigger"`
	Nodes   []ProcessNode `json:"nodes"`
	Edges   []ProcessEdge `json:"edges"`
}

type StateNode struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	IsInitial bool     `json:"is_initial"`
	IsFinal   bool     `json:"is_final"`
	Evidence  []string `json:"evidence"`
}

type Transition struct {
	ID       string   `json:"id"`
	From     string   `json:"from"`
	To       string   `json:"to"`
	Event    string   `json:"event"`
	Guard    string   `json:"guard"`
	Evidence []string `json:"evidence"`
}

type StateMachine struct {
	ID          string       `json:"id"`
	Entity      string       `json:"entity"`
	States      []StateNode  `json:"states"`
	Transitions []Transition `json:"transitions"`
	Evidence    []string     `json:"evidence"`
}

type Field struct {
	ID         string   `json:"id"`
	Entity     string   `json:"entity"`
	Name       string   `json:"name"`
	Type       string   `json:"type"`
	Required   *bool    `json:"required"`
	Constraints string  `json:"constraints"`
	EnumValues []string `json:"enum_values"`
	Evidence   []string `json:"evidence"`
	Confidence string   `json:"confidence"`
}

type Issue struct {
	ID                 string   `json:"id"`
	Type               string   `json:"type"` // conflict|missing|ambiguity|inconsistent
	Severity           string   `json:"severity"`
	Title              string   `json:"title"`
	Detail             string   `json:"detail"`
	RelatedElementIDs  []string `json:"related_element_ids"`
	Evidence           []string `json:"evidence"`
}

// Extraction 是落库的完整结构化结果（extraction_json）。
type Extraction struct {
	SchemaVersion string              `json:"schema_version"`
	Doc           DocInfo             `json:"doc"`
	Roles         []Role              `json:"roles"`
	Features      []Feature           `json:"features"`
	Processes     []Process           `json:"processes"`
	States        []StateMachine      `json:"states"`
	Fields        []Field             `json:"fields"`
	Issues        []Issue             `json:"issues"`
	EvidenceMap   map[string][]string `json:"evidence_map"`
	RepairReport  []string            `json:"repair_report,omitempty"`
}

// 各阶段模型直接返回的中间结构
type profileResult struct {
	Title       string `json:"title"`
	Summary     string `json:"summary"`
	RoleHints   []struct {
		Name string `json:"name"`
	} `json:"role_hints"`
	ProcessHints []struct {
		Name string `json:"name"`
		Kind string `json:"kind"`
	} `json:"process_hints"`
	EntityHints []struct {
		Name string `json:"name"`
	} `json:"entity_hints"`
}

type rolesResult struct {
	Roles []Role `json:"roles"`
}

type featuresResult struct {
	Features []Feature `json:"features"`
}

type processesResult struct {
	Processes []Process `json:"processes"`
}

type statesResult struct {
	States []StateMachine `json:"states"`
}

type fieldsResult struct {
	Fields []Field `json:"fields"`
}

type issuesResult struct {
	Issues []Issue `json:"issues"`
}