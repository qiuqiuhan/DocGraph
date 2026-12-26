import type { Doc, DocDetail, Job } from './types'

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
  jobs: (id: number) => req<{ items: Job[] }>(`/documents/${id}/jobs`),
  versions: (id: number) => req<{ items: VersionMeta[] }>(`/documents/${id}/versions`),
  version: (vid: number) => req<VersionDetail>(`/versions/${vid}`),
  setCurrent: (docId: number, vid: number) =>
    req<{ ok: boolean }>(`/versions/${vid}/current`, { method: 'POST' }),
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