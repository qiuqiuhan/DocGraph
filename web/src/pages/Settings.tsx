import { useEffect, useState } from 'react'
import { api } from '../api'

type Provider = 'deepseek' | 'ollama'

type ModelItem = { id: string; name: string; context_window?: number; max_output_tokens?: number }

// 预设只决定「一组默认值 + 提示文案」，真正起作用的永远是下面三个字段（Base URL / Key / 模型名），
// 所以任何 OpenAI 兼容服务都能用，包括自建网关 —— 不需要改后端就能接。
type Preset = {
  id: string
  label: string
  local: boolean
  base: string
  model: string
  keyHint: string
  note: string
}

const PRESETS: Preset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    local: false,
    base: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    keyHint: '在 platform.deepseek.com →「API Keys」新建并复制完整 Key；保存后这里只显示掩码，属正常现象。',
    note: '调用 DeepSeek 官方 OpenAI 兼容接口，只发送待分析的文本切片；未配置 Key 时分析直接报「模型未配置」，不会产出任何编造内容。',
  },
  {
    id: 'dashscope',
    label: '通义千问（阿里云百炼）',
    local: false,
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    keyHint: '在百炼控制台的「API-KEY」页复制；Base URL 走兼容模式，结尾的 /v1 不要删。',
    note: '阿里云百炼的 OpenAI 兼容端点，模型名如 qwen-plus / qwen-max / qwen3-coder-plus。',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    local: false,
    base: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-plus',
    keyHint: '在 bigmodel.cn 的「API Keys」页复制；智谱的路径是 /api/paas/v4，不是 /v1。',
    note: '智谱开放平台的对话接口，模型名如 glm-4-plus / glm-4-air / glm-4.6。',
  },
  {
    id: 'moonshot',
    label: 'Kimi（月之暗面）',
    local: false,
    base: 'https://api.moonshot.cn/v1',
    model: 'kimi-latest',
    keyHint: '在 platform.moonshot.cn 的「API Key 管理」页复制。',
    note: '月之暗面的 OpenAI 兼容接口，长文档场景可用 kimi-latest 或 moonshot-v1-128k。',
  },
  {
    id: 'doubao',
    label: '豆包（火山方舟）',
    local: false,
    base: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-1-6-250615',
    keyHint: '在火山方舟控制台的「API Key 管理」页复制；模型名既可填模型 ID，也可填推理接入点 ID（ep- 开头）。',
    note: '火山方舟的 OpenAI 兼容接口，路径为 /api/v3；模型名以控制台里的「模型 ID / 接入点 ID」为准。',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    local: false,
    base: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    keyHint: '在 platform.openai.com 的「API keys」页复制；国内网络需要自备代理或中转。',
    note: 'OpenAI 官方接口；国内直连通常不通，可改用下方「其他兼容服务」填中转地址。',
  },
  {
    id: 'custom',
    label: '其他 OpenAI 兼容服务 / 自建网关',
    local: false,
    base: '',
    model: '',
    keyHint: '任何提供 /v1/chat/completions 的服务都行：填完整 Base URL（一般以 /v1 结尾）与模型名；网关不校验 Key 时可以留空。',
    note: '自建网关、vLLM、One-API、LM Studio、公司内网中转都走这一项：地址和模型名手填，不做任何限制。',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    local: true,
    base: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    keyHint: '',
    note: '调用本机 Ollama 服务，请求不出本机；需先启动 ollama 并拉取指令模型（建议 ≥ 7B）。',
  },
]

const PRESET_BY_ID: Record<string, Preset> = Object.fromEntries(PRESETS.map((p) => [p.id, p]))

// 老配置里没有 model.preset，就按 Base URL 反推一个，保证下拉框显示的是「你实际在用的那家」。
function guessPreset(provider: Provider, base: string) {
  if (provider === 'ollama') return 'ollama'
  const norm = (s: string) => s.trim().replace(/\/+$/, '').toLowerCase()
  const hit = PRESETS.find((p) => !p.local && p.base && norm(p.base) === norm(base))
  return hit ? hit.id : 'custom'
}

// 后端把 *_set 以布尔返回，个别历史版本是字符串，这里统一收敛
function isSet(v: unknown) {
  return v === true || v === 'true'
}

function fmtCtx(n?: number) {
  if (!n) return ''
  if (n >= 1000000) return `${Math.round(n / 1048576)}M`
  return n >= 1000 ? `${Math.round(n / 1024)}K` : String(n)
}

export default function Settings() {
  const [preset, setPreset] = useState('deepseek')
  const [deepseekBase, setDeepseekBase] = useState('')
  const [deepseekKey, setDeepseekKey] = useState('')
  const [deepseekModel, setDeepseekModel] = useState('')
  const [ollamaBase, setOllamaBase] = useState('')
  const [ollamaModel, setOllamaModel] = useState('')
  const [keySet, setKeySet] = useState(false)
  const [version, setVersion] = useState('')
  const [healthy, setHealthy] = useState<boolean | null>(null)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('')
  const [models, setModels] = useState<ModelItem[]>([])
  const [mLoading, setMLoading] = useState(false)
  const [mErr, setMErr] = useState('')

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        const p = (s['model.provider'] as Provider) || 'deepseek'
        setDeepseekBase(s['deepseek.base_url'] || '')
        setDeepseekKey(s['deepseek.api_key'] || '')
        setDeepseekModel(s['deepseek.model'] || '')
        setOllamaBase(s['ollama.base_url'] || '')
        setOllamaModel(s['ollama.model'] || '')
        const saved = s['model.preset'] || ''
        setPreset(saved && PRESET_BY_ID[saved] ? saved : guessPreset(p, s['deepseek.base_url'] || ''))
        setKeySet(isSet(s['deepseek.api_key_set']))
      })
      .catch((e) => setMsg({ type: 'err', text: e.message }))
    api
      .health()
      .then((h) => {
        setVersion(h.version)
        setHealthy(h.status === 'ok')
      })
      .catch(() => setHealthy(false))
    // 进页面先按已保存的配置取一次可用的模型清单；失败不打扰，等用户点「刷新」
    setMLoading(true)
    api
      .models()
      .then((r) => setModels(r.items || []))
      .catch(() => {})
      .finally(() => setMLoading(false))
  }, [])

  async function refreshModels() {
    setMErr('')
    setMLoading(true)
    try {
      const saved = await save(true)
      if (!saved) return
      const res = await api.models()
      setModels(res.items || [])
      if (!res.items?.length) setMErr('提供方返回了空清单，可以直接手填模型名。')
    } catch (e) {
      setMErr(e instanceof Error ? e.message : '拉取可用模型失败')
    } finally {
      setMLoading(false)
    }
  }

  // 切换预设只做「填默认值」，不锁死任何字段：用户随后可以任意改地址、改模型名。
  function pickPreset(id: string) {
    const p = PRESET_BY_ID[id]
    setPreset(id)
    setModels([])
    setMErr('')
    if (!p) return
    if (p.local) {
      setOllamaBase(p.base)
      setOllamaModel(p.model)
      return
    }
    // 自定义项不清空已有内容，避免把用户手填的网关地址冲掉
    if (id === 'custom') return
    setDeepseekBase(p.base)
    setDeepseekModel(p.model)
  }

  const current = PRESET_BY_ID[preset] || PRESET_BY_ID.custom
  const provider: Provider = current.local ? 'ollama' : 'deepseek'
  const baseUrl = provider === 'deepseek' ? deepseekBase : ollamaBase
  const modelName = provider === 'deepseek' ? deepseekModel : ollamaModel

  function payload() {
    return {
      'model.provider': provider,
      'model.preset': preset,
      'deepseek.base_url': deepseekBase,
      'deepseek.api_key': deepseekKey,
      'deepseek.model': deepseekModel,
      'ollama.base_url': ollamaBase,
      'ollama.model': ollamaModel,
    }
  }

  async function save(silent = false) {
    setBusy('save')
    if (!silent) setMsg(null)
    try {
      const saved = await api.saveSettings(payload())
      setKeySet(isSet(saved['deepseek.api_key_set']))
      if (!silent) setMsg({ type: 'ok', text: '已保存，下一次分析会用新配置。' })
      return true
    } catch (e) {
      setMsg({ type: 'err', text: e instanceof Error ? e.message : '保存失败' })
      return false
    } finally {
      setBusy('')
    }
  }

  // 测试前先落库，避免「填了但没保存」导致用旧配置探测
  async function test() {
    setMsg(null)
    const stored = await save(true)
    if (!stored) return
    setBusy('test')
    try {
      const res = await api.testSettings()
      setMsg({ type: 'ok', text: res.message })
    } catch (e) {
      setMsg({ type: 'err', text: e instanceof Error ? e.message : '测试失败' })
    } finally {
      setBusy('')
    }
  }

  const port = window.location.port || '8765'
  const clouds = PRESETS.filter((p) => !p.local)
  const locals = PRESETS.filter((p) => p.local)

  return (
    <div className="page settings-page">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p className="page-sub">
            配置保存在本机 data/docgraph.db，API Key 以密文形式存储，不会出现在日志里。
          </p>
        </div>
      </div>

      <div className="settings-grid">
        <div className="settings-row top">
          <section className="card">
            <div className="set-head">
              <div>
                <h2>模型提供方</h2>
                <p className="set-desc">{current.note}</p>
              </div>
              <label className="set-provider">
                <span>供应商</span>
                <select value={preset} onChange={(e) => pickPreset(e.target.value)}>
                  <optgroup label="云端（OpenAI 兼容）">
                    {clouds.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="本地">
                    {locals.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
            </div>

            <div className="set-divider" />

            <div className="set-form">
              <label className="set-field">
                <span>{provider === 'ollama' ? '服务地址' : 'Base URL'}</span>
                <input
                  value={baseUrl}
                  onChange={(e) => (provider === 'ollama' ? setOllamaBase(e.target.value) : setDeepseekBase(e.target.value))}
                  placeholder={current.base || 'https://your-gateway/v1'}
                />
              </label>
              <label className="set-field">
                <span>
                  模型名 <i className="tag">可自定义</i>
                </span>
                <input
                  value={modelName}
                  onChange={(e) => (provider === 'ollama' ? setOllamaModel(e.target.value) : setDeepseekModel(e.target.value))}
                  placeholder={current.model || '任意模型 ID，如 my-model-32b'}
                />
              </label>
              {provider === 'ollama' ? (
                <label className="set-field wide">
                  <span>模型准备</span>
                  <input value={`ollama pull ${ollamaModel || 'qwen2.5:7b'}`} readOnly onFocus={(e) => e.currentTarget.select()} />
                  <em>先在本机拉取模型再回到这里保存；服务地址默认 127.0.0.1:11434，不需要 Key。</em>
                </label>
              ) : (
                <label className="set-field wide">
                  <span>
                    API Key
                    <span className={keySet ? 'badge st-completed' : 'badge st-failed'}>
                      {keySet ? '已配置' : '未配置'}
                    </span>
                  </span>
                  <input
                    type="password"
                    value={deepseekKey}
                    onChange={(e) => setDeepseekKey(e.target.value)}
                    placeholder={keySet ? '已保存，留空掩码即不修改' : preset === 'custom' ? '可留空（网关不校验时）' : 'sk-...'}
                    autoComplete="off"
                  />
                  <em>{current.keyHint}</em>
                </label>
              )}
            </div>

            {msg && (
              <div className={msg.type === 'ok' ? 'banner info set-banner' : 'banner error set-banner'}>
                <span style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</span>
                <button className="link" onClick={() => setMsg(null)}>
                  知道了
                </button>
              </div>
            )}

            <div className="set-foot">
              <span className="set-note">保存后立即生效；测试会先用当前配置发一次最小请求，失败自动重试 3 次。</span>
              <div className="actions">
                <button className="btn" onClick={test} disabled={busy !== ''} type="button">
                  {busy === 'test' ? '测试中…' : '保存并测试连接'}
                </button>
                <button className="btn primary" onClick={() => save()} disabled={busy !== ''}>
                  {busy === 'save' ? '保存中…' : '保存'}
                </button>
              </div>
            </div>
          </section>

          <section className="card">
            <h2>当前状态</h2>
            <div className="kv-list">
              <div>
                <span>提供方</span>
                <b>{current.label}</b>
              </div>
              <div>
                <span>API Key</span>
                <b>{provider === 'ollama' ? '不需要' : keySet ? '已配置' : '未配置'}</b>
              </div>
              <div>
                <span>接口地址</span>
                <b>{baseUrl || '—'}</b>
              </div>
              <div>
                <span>模型</span>
                <b>{modelName || '—'}</b>
              </div>
              <div>
                <span>程序版本</span>
                <b>{version ? `v${version}` : '—'}</b>
              </div>
              <div>
                <span>服务端口</span>
                <b>{port}</b>
              </div>
              <div>
                <span>服务状态</span>
                <b>{healthy === null ? '检测中…' : healthy ? '运行中' : '不可用'}</b>
              </div>
              <div>
                <span>数据目录</span>
                <b>data/（exe 同目录）</b>
              </div>
            </div>
          </section>
        </div>

        <div className="settings-row bottom">
          <section className="card">
            <h2>数据与安全</h2>
            <ul className="tip-list">
              <li>文档、切片、版本与图表都落在 exe 同目录 <code>data/</code>（<code>docgraph.db</code> + <code>files/</code>），不上传第三方。</li>
              <li>只有待分析的文本切片会发给模型服务，原文件与全文不会离开本机。</li>
              <li>API Key 用 Windows DPAPI 加密，换 Windows 账户或拷走数据库都解不开。</li>
              <li>
                换机器时复制整个 <code>data/</code> 目录即可迁移；数据库是 WAL 模式，建议先退出程序再复制。
              </li>
            </ul>
          </section>

          <section className="card">
            <h2>连接不上怎么办</h2>
            <ul className="tip-list">
              <li>先点「保存并测试连接」，它会自动重试 3 次再报错。</li>
              <li>报 404：Base URL 不对。各家路径不一样 —— DeepSeek 是根路径、智谱是 <code>/api/paas/v4</code>、豆包是 <code>/api/v3</code>，其余多为 <code>/v1</code>。</li>
              <li>报 401 / 403：Key 复制不完整、已过期，或该 Key 没有这个模型的权限。</li>
              <li>报模型不存在：点「刷新可用模型」看清单，或检查模型名拼写；Ollama 需先 <code>ollama pull</code>。</li>
              <li>报 TLS 握手 / EOF：多是线路抖动或代理干扰，换网络或开关代理后重试。</li>
            </ul>
          </section>
        </div>

        <div className="settings-row single">
          <section className="card models-card">
            <div className="models-head">
              <h2>
                可用模型
                {models.length > 0 && <span className="count">{models.length}</span>}
              </h2>

              {mErr ? (
                <p className="models-err">{mErr}</p>
              ) : models.length === 0 ? (
                <p className="models-empty">
                  {mLoading
                    ? '正在读取当前配置可用的模型清单…'
                    : provider === 'ollama' || keySet
                      ? '还没有取到清单，点右侧「刷新可用模型」；也可以直接在「模型名」里手填。'
                      : '尚未配置 API Key，配好 Key 后可以拉取清单；也可以直接在「模型名」里手填。'}
                </p>
              ) : (
                <div className="model-chips">
                  {models.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={m.id === modelName ? 'model-chip active' : 'model-chip'}
                      title={
                        m.context_window
                          ? `上下文 ${fmtCtx(m.context_window)}${
                              m.max_output_tokens ? ` · 最大输出 ${fmtCtx(m.max_output_tokens)}` : ''
                            }`
                          : '点击填入模型名'
                      }
                      onClick={() => (provider === 'ollama' ? setOllamaModel(m.id) : setDeepseekModel(m.id))}
                    >
                      {m.id}
                      {m.context_window ? <span className="chip-ctx">{fmtCtx(m.context_window)}</span> : null}
                    </button>
                  ))}
                </div>
              )}

              <button className="btn" type="button" onClick={refreshModels} disabled={mLoading || busy !== ''}>
                {mLoading ? '拉取中…' : '刷新可用模型'}
              </button>
            </div>

            <p className="models-note">
              {provider === 'deepseek'
                ? '清单来自当前 Base URL 的 /models 返回，只作参考 —— 模型名可以手填任意 ID，自建网关、One-API、vLLM 转发的模型同样适用。'
                : '清单来自本机 Ollama /api/tags，同样可以手填任意已拉取的模型名。'}
            </p>
          </section>
        </div>
      </div>

      <div className="page-status">
        <span>
          DocGraph {version ? `v${version}` : ''} · 服务端口 {port} · 配置与数据都在本机 data/ 目录
        </span>
        <span>API Key 以 Windows DPAPI 密文存储，不上传第三方</span>
      </div>
    </div>
  )
}