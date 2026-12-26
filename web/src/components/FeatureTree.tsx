import { useEffect, useMemo, useRef, useState } from 'react'
import MermaidView from './MermaidView'

interface Props {
  source: string
  nodeMap: Record<string, string>
  onPick: (businessId: string) => void
}

type Node = { id: string; label: string; kids: string[] }

// 解析后端生成的 mermaid 树源（flowchart TD + ID["标签"]:::class + 父 --> 子）
function parseTree(source: string) {
  const nodes = new Map<string, Node>()
  const order: string[] = []
  const parent = new Map<string, string>()

  for (const raw of source.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('flowchart') || line.startsWith('classDef') || line.startsWith('class ')) continue

    const edge = /^([^\s[\](){}]+)\s*-->\s*([^\s[\](){}]+)$/.exec(line)
    if (edge) {
      parent.set(edge[2], edge[1])
      continue
    }
    const node = /^([^\s[\](){}]+)\s*\[\s*"?([^"\]]*)"?\s*\]/.exec(line)
    if (node) {
      const id = node[1]
      if (!nodes.has(id)) {
        nodes.set(id, { id, label: node[2].replace(/&quot;/g, '"').replace(/&amp;/g, '&'), kids: [] })
        order.push(id)
      }
    }
  }

  const roots: string[] = []
  for (const id of order) {
    const p = parent.get(id)
    const n = nodes.get(id)!
    if (p && nodes.has(p) && p !== id) nodes.get(p)!.kids.push(id)
    else roots.push(id)
  }
  return { nodes, roots }
}

export default function FeatureTree({ source, nodeMap, onPick }: Props) {
  const { nodes, roots } = useMemo(() => parseTree(source), [source])
  const root = roots.length === 1 ? nodes.get(roots[0]) : undefined
  const colsRef = useRef<HTMLDivElement>(null)
  const [rail, setRail] = useState<{ left: number; width: number } | null>(null)

  // 根节点到各模块的横杆：按首尾两列落点实测，避免拉到最后一列右侧多出一截
  useEffect(() => {
    const box = colsRef.current
    if (!box) return
    const measure = () => {
      const cols = box.querySelectorAll<HTMLElement>('.ftree-col')
      if (cols.length === 0) {
        setRail(null)
        return
      }
      const boxRect = box.getBoundingClientRect()
      const first = cols[0].getBoundingClientRect()
      const last = cols[cols.length - 1].getBoundingClientRect()
      const left = Math.round(first.left - boxRect.left + 12)
      const right = Math.round(last.left - boxRect.left + 12)
      setRail({ left, width: Math.max(0, right - left) })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [source])

  // 解析不出唯一的根就退回 mermaid 渲染，避免空白
  if (!root) return <MermaidView source={source} nodeMap={nodeMap} onNodeClick={onPick} variant="tree" />

  const groups = root.kids.map((k) => nodes.get(k)!).filter(Boolean)
  const cols = Math.min(Math.max(groups.length, 1), 5)
  const leafCount = Math.max(nodes.size - 1, 0)

  const pick = (id: string) => {
    const biz = nodeMap[id]
    if (biz) onPick(biz)
  }

  const rows = (id: string): React.ReactNode => {
    const n = nodes.get(id)!
    return (
      <li className="ftree-item" key={n.id}>
        <div className="ftree-row">
          <button className="ftree-box leaf" title={n.label} onClick={() => pick(n.id)}>
            {n.label}
          </button>
        </div>
        {n.kids.length > 0 && <ul className="ftree-kids">{n.kids.map((k) => rows(k))}</ul>}
      </li>
    )
  }

  return (
    <div className="canvas-wrap canvas-wrap-tree">
      <div className="ftree">
        <div className="ftree-inner">
          <div className="ftree-root-row">
            <button className="ftree-box root" title={root.label} onClick={() => pick(root.id)}>
              {root.label}
            </button>
            <span className="ftree-stub" />
          </div>

          {groups.length > 0 ? (
            <div className="ftree-cols" style={{ ['--cols' as string]: cols }} ref={colsRef}>
              {rail && <span className="ftree-rail" style={{ left: `${rail.left}px`, width: `${rail.width}px` }} />}
              {groups.map((g) => (
                <div className="ftree-col" key={g.id}>
                  <button className="ftree-box mod" title={g.label} onClick={() => pick(g.id)}>
                    {g.label}
                  </button>
                  {g.kids.length > 0 ? (
                    <ul className="ftree-kids">{g.kids.map((k) => rows(k))}</ul>
                  ) : (
                    <p className="ftree-empty">暂无子功能</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="ftree-empty">这条结构只有根节点，没有更细的功能拆分。</p>
          )}
        </div>
        <p className="ftree-hint">
          {groups.length} 个模块 · {leafCount} 个功能点 · 点任一项查看原文依据
        </p>
      </div>
    </div>
  )
}