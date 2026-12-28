import { useLayoutEffect, useMemo, useRef, useState } from 'react'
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

const clampScale = (v: number) => Number(Math.min(3, Math.max(0.2, v)).toFixed(2))

export default function FeatureTree({ source, nodeMap, onPick }: Props) {
  const { nodes, roots } = useMemo(() => parseTree(source), [source])
  const root = roots.length === 1 ? nodes.get(roots[0]) : undefined

  const colsRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const dragging = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const moved = useRef(false)
  const [rail, setRail] = useState<{ left: number; width: number } | null>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })

  // 根节点到各模块的横杆：按首尾两列落点实测，避免拉到最后一列右侧多出一截。
  // 用 offsetLeft 而不是 getBoundingClientRect —— 画布整体有 scale 变换，rect 会被缩放，量出来的线会错位。
  useLayoutEffect(() => {
    const box = colsRef.current
    if (!box) return
    const measure = () => {
      const cols = box.querySelectorAll<HTMLElement>('.ftree-col')
      if (cols.length === 0) {
        setRail(null)
        return
      }
      const first = cols[0].offsetLeft
      const last = cols[cols.length - 1].offsetLeft
      const left = Math.round(first + 12)
      setRail({ left, width: Math.max(0, Math.round(last + 12 - left)) })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [source])

  // 按给定比例摆放并对齐：横向居中（图比画布宽时露出中间），纵向居中
  function place(next: number) {
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    const w = host.offsetWidth
    const h = host.offsetHeight
    const bw = box.clientWidth
    const bh = box.clientHeight
    if (!w || !h || !bw || !bh) return
    setScale(next)
    setOffset({
      x: Math.round((bw - w * next) / 2),
      // 比画布矮就垂直居中；比画布高就贴顶，保证一打开先看见根节点
      y: Math.max(0, Math.round((bh - h * next) / 2)),
    })
  }

  // 默认视图：装得下就 1:1；比画布大就缩到刚好放下，但最多缩到 60%，再小就交给用户拖
  function defaultView() {
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    const w = host.offsetWidth
    const h = host.offsetHeight
    const bw = box.clientWidth
    const bh = box.clientHeight
    if (!w || !h || !bw || !bh) return
    const fit = Math.min((bw - 32) / w, (bh - 32) / h)
    place(Number(Math.min(1, Math.max(0.6, fit)).toFixed(3)))
  }

  // 按钮缩放：以画布中心为锚点。之前只改 scale、不动 offset，一按放大图就整体往右下跑。
  function zoomBy(delta: number) {
    const box = boxRef.current
    if (!box) return
    const next = clampScale(scale + delta)
    const cx = box.clientWidth / 2
    const cy = box.clientHeight / 2
    const k = next / scale
    setOffset({ x: cx - (cx - offset.x) * k, y: cy - (cy - offset.y) * k })
    setScale(next)
  }

  // 整棵树缩放进可视区域
  function fitView() {
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    const w = host.offsetWidth
    const h = host.offsetHeight
    const bw = box.clientWidth
    const bh = box.clientHeight
    if (!w || !h || !bw || !bh) return
    const s = Math.min((bw - 32) / w, (bh - 32) / h, 1.6)
    place(clampScale(Math.max(0.2, s)))
  }

  // 树渲染完再摆一次，避免按未定稿尺寸居中。
  // 挂载当年那一帧 offsetWidth 可能还是 0（样式没结算），所以除了 rAF 还挂一个 ResizeObserver 兜底，
  // 每次换文档只自动摆一次，之后交给用户自己缩放。
  const placedFor = useRef('')
  useLayoutEffect(() => {
    placedFor.current = ''
    const host = hostRef.current
    const box = boxRef.current
    if (!host || !box) return
    const key = `${source.length}:${root?.id ?? ''}`
    const tryPlace = () => {
      if (placedFor.current === key) return
      if (!host.offsetWidth || !host.offsetHeight) return
      defaultView()
      placedFor.current = key
    }
    const id = requestAnimationFrame(tryPlace)
    const ro = new ResizeObserver(tryPlace)
    ro.observe(host)
    ro.observe(box)
    return () => {
      cancelAnimationFrame(id)
      ro.disconnect()
    }
  }, [source, root?.id])

  // 解析不出唯一的根就退回 mermaid 渲染，避免空白
  if (!root) return <MermaidView source={source} nodeMap={nodeMap} onNodeClick={onPick} variant="tree" />

  const groups = root.kids.map((k) => nodes.get(k)!).filter(Boolean)
  // 列数必须等于模块数：之前上限 5 列 + 窄屏 CSS 固定 3 列，
  // 一模组一列才对得上横杆与竖线，一换行连线就全错位
  const cols = Math.max(groups.length, 1)
  const leafCount = Math.max(nodes.size - 1, 0)

  const pick = (id: string) => {
    if (moved.current) return // 刚刚是拖动，不是点击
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
      <div
        className="canvas"
        ref={boxRef}
        onWheel={(e) => {
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          const px = e.clientX - rect.left
          const py = e.clientY - rect.top
          const next = clampScale(scale + (e.deltaY > 0 ? -0.1 : 0.1))
          const k = next / scale
          // 以鼠标位置为锚点缩放
          setOffset({ x: px - (px - offset.x) * k, y: py - (py - offset.y) * k })
          setScale(next)
        }}
        onMouseDown={(e) => {
          moved.current = false
          dragging.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
        }}
        onMouseMove={(e) => {
          const d = dragging.current
          if (!d) return
          const dx = e.clientX - d.x
          const dy = e.clientY - d.y
          if (!moved.current && Math.abs(dx) + Math.abs(dy) > 4) moved.current = true
          if (!moved.current) return
          setOffset({ x: d.ox + dx, y: d.oy + dy })
        }}
        onMouseUp={() => {
          dragging.current = null
        }}
        onMouseLeave={() => {
          dragging.current = null
        }}
        onDoubleClick={() => fitView()}
      >
        <div
          className="canvas-inner ftree-canvas"
          ref={hostRef}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        >
          <div className="ftree-root-row">
            <button className="ftree-box root" title={root.label} onClick={() => pick(root.id)}>
              {root.label}
            </button>
            <span className="ftree-stub" />
          </div>

          {groups.length > 0 ? (
            <div
              className="ftree-cols"
              style={{
                ['--cols' as string]: cols,
                // 行内列数压过 CSS 媒体查询里的固定值，保证「几列 = 几个模块」
                gridTemplateColumns: `repeat(${cols}, minmax(120px, max-content))`,
              }}
              ref={colsRef}
            >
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
      </div>

      <p className="ftree-hint">
        {groups.length} 个模块 · {leafCount} 个功能点
        <span className="ftree-hint-more"> · 点节点看原文依据 · 滚轮缩放 · 拖动平移</span>
      </p>

      <div className="canvas-tools">
        <button onClick={() => zoomBy(0.2)} title="放大">
          ＋
        </button>
        <button onClick={() => zoomBy(-0.2)} title="缩小">
          －
        </button>
        <button onClick={() => fitView()} title="整棵树缩放进可视区域（也可双击画布）">
          适应
        </button>
        <button onClick={() => place(1)} title="回到 1:1 原尺寸">
          1:1
        </button>
        <span className="zoom-label">{Math.round(scale * 100)}%</span>
      </div>
    </div>
  )
}