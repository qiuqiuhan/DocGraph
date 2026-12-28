import type { ChunkRow, Doc, DocDetail, Job, VersionDetail, VersionMeta } from './types'

export class ApiError extends Error {
  code: number
  data: any
  constructor(msg: string, code: number, data: any) {
    super(msg)
    this.code = code
    this.data = data
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch('/api' + path, init)
  let body: any = null
  try {
    body = await res.json()
  } catch {
    throw new ApiError(`响应不是 JSON（HTTP ${res.status}）`, -1, null)
  }
  if (body.code !== 0) {
    throw new ApiError(body.msg || `请求失败（HTTP ${res.status}）`, body.code, body.data)
  }
  return body.data as T
}

// 从 Content-Disposition 里取文件名：优先 RFC 5987 的 filename*=UTF-8''…
// （中文名只有这一份是编码正确的，filename="…" 那份是 ASCII 兜底）
function fileNameFromCD(cd: string | null): string {
  if (!cd) return ''
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)
  if (star) {
    try {
      return decodeURIComponent(star[1])
    } catch {
      /* 编码坏了就退回下面的普通 filename */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(cd)
  return plain ? plain[1] : ''
}

export const api = {
  health: () => req<{ status: string; version: string; pid: number }>('/health'),

  listDocs: () => req<{ items: Doc[] }>('/documents'),
  getDoc: (id: number) => req<DocDetail>(`/documents/${id}`),
  upload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<{ document: Doc; job_id: number }>('/documents', { method: 'POST', body: fd })
  },
  remove: (id: number) => req<{ deleted: number }>(`/documents/${id}`, { method: 'DELETE' }),
  retry: (id: number) => req<{ job_id: number }>(`/documents/${id}/retry`, { method: 'POST' }),
  // 用保存的源文件重新解析（切分与字数都会重算）
  reparse: (id: number) => req<{ job_id: number }>(`/documents/${id}/reparse`, { method: 'POST' }),
  jobs: (id: number) => req<{ items: Job[] }>(`/documents/${id}/jobs`),
  versions: (id: number) => req<{ items: VersionMeta[] }>(`/documents/${id}/versions`),
  version: (vid: number) => req<VersionDetail>(`/versions/${vid}`),
  setCurrent: (docId: number, vid: number) =>
    req<{ ok: boolean }>(`/versions/${vid}/current`, { method: 'POST' }),
  removeVersion: (vid: number) => req<{ deleted: number }>(`/versions/${vid}`, { method: 'DELETE' }),
  analyze: (id: number) => req<{ job_id: number }>(`/documents/${id}/analyze`, { method: 'POST' }),
  saveVersion: (vid: number, extraction: string, note: string) =>
    req<{ version: VersionMeta; warnings: string[]; diagram_count: number }>(`/versions/${vid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extraction, note }),
    }),
  updateDiagram: (vid: number, did: number, source: string) =>
    req<{ ok: boolean }>(`/versions/${vid}/diagrams/${did}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mermaid_source: source }),
    }),
  exportURL: (vid: number, format: 'json' | 'mmd', diagramId?: number) =>
    `/api/versions/${vid}/export?format=${format}` + (diagramId ? `&diagram=${diagramId}` : ''),
  // 导出走 fetch + Blob：用 window.location.href 触发时，后端一返回 4xx
  // 整个页面会被替换成一段 JSON 错误文本，看着像程序崩了。
  download: async (vid: number, format: 'json' | 'mmd', diagramId?: number) => {
    const url = `/api/versions/${vid}/export?format=${format}` + (diagramId ? `&diagram=${diagramId}` : '')
    const res = await fetch(url)
    if (!res.ok) {
      let msg = `导出失败（HTTP ${res.status}）`
      try {
        const body = await res.json()
        if (body?.msg) msg = body.msg
      } catch {
        /* 响应不是 JSON：保留上面的默认文案 */
      }
      throw new ApiError(msg, res.status, null)
    }
    const blob = await res.blob()
    const name = fileNameFromCD(res.headers.get('Content-Disposition')) || `docgraph-v${vid}.${format}`
    const objURL = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = objURL
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(objURL), 3000)
    return name
  },
  chunks: (docId: number, ids: string[]) =>
    req<{ items: ChunkRow[] }>(`/documents/${docId}/chunks?ids=${encodeURIComponent(ids.join(','))}`),

  settings: () => req<Record<string, string>>('/settings'),
  saveSettings: (kv: Record<string, string>) =>
    req<Record<string, string>>('/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(kv),
    }),
  testSettings: () => req<{ ok: boolean; message: string }>('/settings/test', { method: 'POST' }),
  models: () =>
    req<{
      items: { id: string; name: string; context_window?: number; max_output_tokens?: number }[]
      current: string
    }>('/settings/models'),
}