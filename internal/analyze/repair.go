package analyze

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	reRoleID       = regexp.MustCompile(`^R-\d{2}$`)
	reFeatureID    = regexp.MustCompile(`^F-\d{2}(-\d{2}){0,2}$`)
	reProcessID    = regexp.MustCompile(`^P-\d{2}$`)
	reProcessNode  = regexp.MustCompile(`^P-\d{2}-N\d{2}$`)
	reStateID      = regexp.MustCompile(`^S-\d{2}$`)
	reStateNode    = regexp.MustCompile(`^S-\d{2}-ST\d{2}$`)
	reTransitionID = regexp.MustCompile(`^S-\d{2}-TR\d{2}$`)
	reFieldID      = regexp.MustCompile(`^FD-\d{2}$`)
	reIssueID      = regexp.MustCompile(`^I-\d{2}$`)
	reChunkID      = regexp.MustCompile(`^c-\d+(?:-\d{6})?$`) // 兼容旧格式 c-000123 与新格式 c-1-000123
)

// Repair 对模型输出做一致性修复：非法 ID、悬空引用、重复、无证据等。
// 返回人类可读的修复记录，供界面提示"为什么节点比预期的少"。
func Repair(e *Extraction, allowed map[string]bool) []string {
	report := []string{}

	filterEvidence := func(ev []string) []string {
		out := make([]string, 0, len(ev))
		seen := map[string]bool{}
		for _, id := range ev {
			id = strings.TrimSpace(id)
			if !reChunkID.MatchString(id) || !allowed[id] || seen[id] {
				continue
			}
			seen[id] = true
			out = append(out, id)
		}
		return out
	}

	// 角色
	{
		seen := map[string]bool{}
		kept := e.Roles[:0]
		for _, r := range e.Roles {
			r.ID, r.Name = strings.TrimSpace(r.ID), strings.TrimSpace(r.Name)
			if !reRoleID.MatchString(r.ID) || r.Name == "" || seen[r.ID] {
				report = append(report, fmt.Sprintf("丢弃非法或重复角色 %q", r.ID))
				continue
			}
			seen[r.ID] = true
			r.Evidence = filterEvidence(r.Evidence)
			if len(r.Evidence) == 0 {
				r.Confidence = "low"
			}
			kept = append(kept, r)
		}
		e.Roles = kept
	}

	// 功能树
	{
		seen := map[string]bool{}
		kept := e.Features[:0]
		for _, f := range e.Features {
			f.ID, f.Name = strings.TrimSpace(f.ID), strings.TrimSpace(f.Name)
			if !reFeatureID.MatchString(f.ID) || f.Name == "" || seen[f.ID] {
				report = append(report, fmt.Sprintf("丢弃非法或重复功能 %q", f.ID))
				continue
			}
			seen[f.ID] = true
			f.Evidence = filterEvidence(f.Evidence)
			if len(f.Evidence) == 0 {
				f.Confidence = "low"
			}
			kept = append(kept, f)
		}
		e.Features = kept

		parentOf := map[string]*string{}
		for i := range e.Features {
			parentOf[e.Features[i].ID] = e.Features[i].ParentID
		}
		for i := range e.Features {
			pid := e.Features[i].ParentID
			if pid == nil {
				continue
			}
			target := strings.TrimSpace(*pid)
			if _, exist := parentOf[target]; !exist {
				report = append(report, fmt.Sprintf("功能 %s 的父节点 %q 不存在，已提升为根节点", e.Features[i].ID, target))
				e.Features[i].ParentID = nil
				continue
			}
			// 环路检测
			cur := target
			for step := 0; step < 6; step++ {
				if cur == e.Features[i].ID {
					report = append(report, fmt.Sprintf("功能 %s 的父链成环，已提升为根节点", e.Features[i].ID))
					e.Features[i].ParentID = nil
					break
				}
				next, ok := parentOf[cur]
				if !ok || next == nil {
					break
				}
				cur = *next
			}
		}
	}

	// 角色与功能引用集合
	roleSet := map[string]bool{}
	for _, r := range e.Roles {
		roleSet[r.ID] = true
	}
	featureSet := map[string]bool{}
	for _, f := range e.Features {
		featureSet[f.ID] = true
	}

	// 流程
	{
		seen := map[string]bool{}
		kept := e.Processes[:0]
		for _, p := range e.Processes {
			p.ID, p.Name = strings.TrimSpace(p.ID), strings.TrimSpace(p.Name)
			if !reProcessID.MatchString(p.ID) || p.Name == "" || seen[p.ID] {
				report = append(report, fmt.Sprintf("丢弃非法或重复流程 %q", p.ID))
				continue
			}
			seen[p.ID] = true

			nodeSeen := map[string]bool{}
			nodeKept := p.Nodes[:0]
			hasStart, hasEnd := false, false
			for _, n := range p.Nodes {
				n.ID, n.Name = strings.TrimSpace(n.ID), strings.TrimSpace(n.Name)
				if !reProcessNode.MatchString(n.ID) || n.Name == "" || nodeSeen[n.ID] {
					report = append(report, fmt.Sprintf("丢弃流程 %s 中非法或重复节点 %q", p.ID, n.ID))
					continue
				}
				if !strings.HasPrefix(n.ID, p.ID+"-") {
					report = append(report, fmt.Sprintf("节点 %s 不属于流程 %s，已丢弃", n.ID, p.ID))
					continue
				}
				nodeSeen[n.ID] = true
				switch n.Type {
				case "start":
					hasStart = true
				case "end":
					hasEnd = true
				case "task", "decision", "io", "parallel":
				default:
					n.Type = "task"
				}
				n.Evidence = filterEvidence(n.Evidence)
				if len(n.Evidence) == 0 {
					n.Confidence = "low"
				}
				actors := n.ActorRoleIDs[:0]
				for _, a := range n.ActorRoleIDs {
					if roleSet[strings.TrimSpace(a)] {
						actors = append(actors, strings.TrimSpace(a))
					}
				}
				n.ActorRoleIDs = actors
				if n.FeatureID != "" && !featureSet[n.FeatureID] {
					n.FeatureID = ""
				}
				nodeKept = append(nodeKept, n)
			}
			p.Nodes = nodeKept

			if !hasStart || !hasEnd {
				report = append(report, fmt.Sprintf("流程 %s 缺少开始或结束节点，已整体丢弃", p.ID))
				continue
			}

			edgeKept := p.Edges[:0]
			for _, ed := range p.Edges {
				ed.From, ed.To = strings.TrimSpace(ed.From), strings.TrimSpace(ed.To)
				if !nodeSeen[ed.From] || !nodeSeen[ed.To] {
					report = append(report, fmt.Sprintf("流程 %s 的连线 %s→%s 端点不存在，已丢弃", p.ID, ed.From, ed.To))
					continue
				}
				switch ed.Kind {
				case "normal", "branch", "exception":
				default:
					ed.Kind = "normal"
				}
				edgeKept = append(edgeKept, ed)
			}
			p.Edges = edgeKept
			kept = append(kept, p)
		}
		e.Processes = kept
	}

	// 状态机
	{
		seen := map[string]bool{}
		kept := e.States[:0]
		for _, sm := range e.States {
			sm.ID, sm.Entity = strings.TrimSpace(sm.ID), strings.TrimSpace(sm.Entity)
			if !reStateID.MatchString(sm.ID) || sm.Entity == "" || seen[sm.ID] {
				report = append(report, fmt.Sprintf("丢弃非法或重复状态机 %q", sm.ID))
				continue
			}
			seen[sm.ID] = true

			stateSeen := map[string]bool{}
			stateKept := sm.States[:0]
			initialCount := 0
			for _, st := range sm.States {
				st.ID, st.Name = strings.TrimSpace(st.ID), strings.TrimSpace(st.Name)
				if !reStateNode.MatchString(st.ID) || st.Name == "" || stateSeen[st.ID] || !strings.HasPrefix(st.ID, sm.ID+"-") {
					report = append(report, fmt.Sprintf("丢弃状态机 %s 中非法状态 %q", sm.ID, st.ID))
					continue
				}
				stateSeen[st.ID] = true
				if st.IsInitial {
					initialCount++
				}
				st.Evidence = filterEvidence(st.Evidence)
				stateKept = append(stateKept, st)
			}
			sm.States = stateKept
			if len(sm.States) < 2 {
				report = append(report, fmt.Sprintf("状态机 %s 有效状态不足 2 个，已丢弃", sm.ID))
				continue
			}
			if initialCount == 0 {
				sm.States[0].IsInitial = true
				report = append(report, fmt.Sprintf("状态机 %s 缺少初始状态，已取第一个状态为初始", sm.ID))
			} else if initialCount > 1 {
				fixed := false
				for i := range sm.States {
					if sm.States[i].IsInitial {
						if fixed {
							sm.States[i].IsInitial = false
						} else {
							fixed = true
						}
					}
				}
				report = append(report, fmt.Sprintf("状态机 %s 有多个初始状态，已只保留第一个", sm.ID))
			}

			trKept := sm.Transitions[:0]
			for _, tr := range sm.Transitions {
				tr.ID = strings.TrimSpace(tr.ID)
				tr.From, tr.To = strings.TrimSpace(tr.From), strings.TrimSpace(tr.To)
				tr.Event, tr.Guard = strings.TrimSpace(tr.Event), strings.TrimSpace(tr.Guard)
				if !reTransitionID.MatchString(tr.ID) || !stateSeen[tr.From] || !stateSeen[tr.To] {
					report = append(report, fmt.Sprintf("状态机 %s 的流转 %s 非法或端点不存在，已丢弃", sm.ID, tr.ID))
					continue
				}
				tr.Evidence = filterEvidence(tr.Evidence)
				trKept = append(trKept, tr)
			}
			sm.Transitions = trKept
			sm.Evidence = filterEvidence(sm.Evidence)
			kept = append(kept, sm)
		}
		e.States = kept
	}

	// 字段
	{
		seen := map[string]bool{}
		kept := e.Fields[:0]
		for _, f := range e.Fields {
			f.ID, f.Name = strings.TrimSpace(f.ID), strings.TrimSpace(f.Name)
			if !reFieldID.MatchString(f.ID) || f.Name == "" || seen[f.ID] {
				report = append(report, fmt.Sprintf("丢弃非法或重复字段 %q", f.ID))
				continue
			}
			seen[f.ID] = true
			f.Evidence = filterEvidence(f.Evidence)
			if len(f.Evidence) == 0 {
				f.Confidence = "low"
			}
			kept = append(kept, f)
		}
		e.Fields = kept
	}

	// 问题：无证据的一律丢弃，避免不可核对的判断
	{
		seen := map[string]bool{}
		kept := e.Issues[:0]
		dropped := 0
		for _, is := range e.Issues {
			is.ID = strings.TrimSpace(is.ID)
			if !reIssueID.MatchString(is.ID) || is.Title == "" || seen[is.ID] {
				report = append(report, fmt.Sprintf("丢弃非法或重复问题 %q", is.ID))
				continue
			}
			seen[is.ID] = true
			is.Evidence = filterEvidence(is.Evidence)
			if len(is.Evidence) == 0 {
				dropped++
				continue
			}
			kept = append(kept, is)
		}
		e.Issues = kept
		if dropped > 0 {
			report = append(report, fmt.Sprintf("丢弃 %d 条找不到原文证据的问题", dropped))
		}
	}

	// 派生 evidence_map（不依赖模型自己汇总，避免两处不一致）
	e.EvidenceMap = map[string][]string{}
	put := func(id string, ev []string) {
		if len(ev) > 0 {
			e.EvidenceMap[id] = ev
		}
	}
	for _, r := range e.Roles {
		put(r.ID, r.Evidence)
	}
	for _, f := range e.Features {
		put(f.ID, f.Evidence)
	}
	for _, p := range e.Processes {
		for _, n := range p.Nodes {
			put(n.ID, n.Evidence)
		}
	}
	for _, sm := range e.States {
		put(sm.ID, sm.Evidence)
		for _, st := range sm.States {
			put(st.ID, st.Evidence)
		}
		// 状态迁移也要进 evidence_map：否则「这条迁移是从哪句话读出来的」无从核对
		for _, tr := range sm.Transitions {
			put(tr.ID, tr.Evidence)
		}
	}
	for _, f := range e.Fields {
		put(f.ID, f.Evidence)
	}
	for _, is := range e.Issues {
		put(is.ID, is.Evidence)
	}

	return report
}