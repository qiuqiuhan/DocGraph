export type DocStatus = 'uploaded' | 'parsing' | 'parsed' | 'analyzing' | 'completed' | 'failed'

export interface Doc {
  id: number
  file_name: string
  ext: string
  size_bytes: number
  page_count: number | null
  char_count: number | null
  status: DocStatus
  last_error: string | null
  created_at: string
  updated_at: string
}

export interface Job {
  id: number
  document_id: number
  job_type: 'parse' | 'analyze'
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  attempt: number
  progress: number
  stage: string | null
  error_code: string | null
  error_message: string | null
}

export interface DocDetail {
  document: Doc
  chunk_count: number
  current_version_no: number
  latest_job: Job | null
}

export interface VersionMeta {
  id: number
  document_id: number
  version_no: number
  source: string
  note: string | null
  provider: string | null
  model_name: string | null
  prompt_version: string | null
  prompt_tokens: number | null
  completion_tokens: number | null
  elapsed_ms: number | null
  is_current: boolean
  created_at: string
}

export interface DiagramRow {
  id: number
  version_id: number
  diagram_type: 'flowchart' | 'feature_tree' | 'state_diagram'
  diagram_key: string
  title: string
  mermaid_source: string
  node_map_json: string
  order_index: number
}

export interface VersionDetail {
  version: VersionMeta
  extraction: string
  diagrams: DiagramRow[]
}

export interface ChunkRow {
  chunk_id: string
  order_index: number
  section_title: string | null
  section_path: string | null
  level: number
  page_no: number | null
  content: string
}