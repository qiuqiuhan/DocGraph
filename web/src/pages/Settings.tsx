import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api'

type Provider = 'deepseek' | 'ollama'

type ModelItem = { id: string; name: string; context_window?: number; max_output_tokens?: number }

// 预设只决定「一组默认值 + 提示文案」，真正起作用的永远是下面三个字段（Base URL / Key / 模型名），
// 所以任何 OpenAI 兼容服务都能用，包括自建网关 —— 不需要改后端就能接。
type Preset = {
  id: string
  label: string // 完整名称，用在下拉/提示里
  short: string // 胶囊上的短名称，长名字塞不进按钮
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
    short: 'DeepSeek 官方',
    local: false,
    base: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    keyHint: '在 platform.deepseek.com →「API Keys」新建并复制完整 Key；保存后这里只显示掩码，属正常现象。',
    note: '调用 DeepSeek 官方 OpenAI 兼容接口，只发送待分析的文本切片；未配置 Key 时分析直接报「模型未配置」，不会产出任何编造内容。',
  },
  {
    id: 'dashscope',
    label: '通义千问（阿里云百炼）',
    short: '通义千问',
    local: false,
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    keyHint: '在百炼控制台的「API-KEY」页复制；Base URL 走兼容模式，结尾的 /v1 不要删。',
    note: '阿里云百炼的 OpenAI 兼容端点，模型名如 qwen-plus / qwen-max / qwen3-coder-plus。',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    short: '智谱 GLM',
    local: false,
    base: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-plus',
    keyHint: '在 bigmodel.cn 的「API Keys」页复制；智谱的路径是 /api/paas/v4，不是 /v1。',
    note: '智谱开放平台的对话接口，模型名如 glm-4-plus / glm-4-air / glm-4.6。',
  },
  {
    id: 'moonshot',
    label: 'Kimi（月之暗面）',
    short: 'Kimi',
    local: false,
    base: 'https://api.moonshot.cn/v1',
    model: 'kimi-latest',
    keyHint: '在 platform.moonshot.cn 的「API Key 管理」页复制。',
    note: '月之暗面的 OpenAI 兼容接口，长文档场景可用 kimi-latest 或 moonshot-v1-128k。',
  },
  {
    id: 'doubao',
    label: '豆包（火山方舟）',
    short: '豆包',
    local: false,
    base: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-1-6-250615',
    keyHint: '在火山方舟控制台的「API Key 管理」页复制；模型名既可填模型 ID，也可填推理接入点 ID（ep- 开头）。',
    note: '火山方舟的 OpenAI 兼容接口，路径为 /api/v3；模型名以控制台里的「模型 ID / 接入点 ID」为准。',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    short: 'OpenAI',
    local: false,
    base: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    keyHint: '在 platform.openai.com 的「API keys」页复制；国内网络需要自备代理或中转。',
    note: 'OpenAI 官方接口；国内直连通常不通，可改用「自定义 OpenAI」填中转地址。',
  },
  {
    id: 'custom',
    label: '其他 OpenAI 兼容服务 / 自建网关',
    short: '自定义 OpenAI',
    local: false,
    base: '',
    model: '',
    keyHint: '任何提供 /v1/chat/completions 的服务都行：填完整 Base URL（一般以 /v1 结尾）与模型名；网关不校验 Key 时可以留空。',
    note: '自建网关、vLLM、One-API、LM Studio、公司内网中转都走这一项：地址和模型名手填，不做任何限制。',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    short: 'Ollama 本地',
    local: true,
    base: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    keyHint: '',
    note: '调用本机 Ollama 服务，请求不出本机；需先启动 ollama 并拉取指令模型（建议 ≥ 7B）。',
  },
]

const PRESET_BY_ID: Record<string, Preset> = Object.fromEntries(PRESETS.map((p) => [p.id, p]))

// 左侧二级导航：每项自带页头标题与说明，切 tab 时页头跟着换
type Tab = 'model' | 'data' | 'service'

const TABS: { id: Tab; label: string; title: string; desc: string; icon: ReactNode }[] = [
  {
    id: 'model',
    label: '模型与接口',
    title: '模型与接口',
    desc: '配置大模型服务商与 API Key，用于需求文档智能拆解。',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <path d="M4 7.5h9M19 7.5h1M4 16.5h3M13 16.5h7" />
        <circle cx="16" cy="7.5" r="2.4" />
        <circle cx="10" cy="16.5" r="2.4" />
      </svg>
    ),
  },
  {
    id: 'data',
    label: '数据与安全',
    title: '数据与安全',
    desc: '文档、切片与密钥都存在本机，这里说明边界在哪。',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3.4 5 6.2v5.1c0 4.2 2.9 7.4 7 9.3 4.1-1.9 7-5.1 7-9.3V6.2Z" />
        <path d="M9.2 12.1l2 2 3.6-3.9" />
      </svg>
    ),
  },
  {
    id: 'service',
    label: '本地服务与目录',
    title: '本地服务与目录',
    desc: '程序在哪个端口跑、数据落在哪些文件里、怎么重启与迁移。',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3.6" y="4.4" width="16.8" height="6.2" rx="2" />
        <rect x="3.6" y="13.4" width="16.8" height="6.2" rx="2" />
        <path d="M7.4 7.5h.01M7.4 16.5h.01" />
      </svg>
    ),
  },
]

// 老配置里没有 model.preset，就按 Base URL 反推一个，保证显示的是「你实际在用的那家」。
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
  const [tab, setTab] = useState<Tab>('model')
  const [preset, setPreset] = useState('deepseek')
  const [deepseekBase, setDeepseekBase] = useState('')
  const [deepseekKey, setDeepseekKey] = useState('')
  const [deepseekModel, setDeepseekModel] = useState('')
  const [ollamaBase, setOllamaBase] = useState('')
  const [ollamaModel, setOllamaModel] = useState('')
  const [keySet, setKeySet] = useState(false)
  const [showKey, setShowKey] = useState(false) // 眼睛按钮：临时明文查看已保存的 Key
  const [version, setVersion] = useState('')
  const [pid, setPid] = useState(0)
  const [healthy, setHealthy] = useState<boolean | null>(null)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('')
  const [models, setModels] = useState<ModelItem[]>([])
  const [mLoading, setMLoading] = useState(false)
  const [mErr, setMErr] = useState('')
  const [copied, setCopied] = useState('')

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
        setPid(h.pid)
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
    const prev = preset
    setPreset(id)
    setModels([])
    setMErr('')
    setShowKey(false)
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
    // 换到另一家云端服务时，原来那家的 Key 一定用不了：
    // 留着它保存后，测试连接会拿 A 家的 Key 去请求 B 家，报错信息也会误导人。
    if (prev !== id) {
      setDeepseekKey('')
      setKeySet(false)
      setMsg({ type: 'ok', text: `已切换到「${p.label}」，API Key 已清空（旧 Key 对新服务无效），请填写后保存。` })
    }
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

  // 复制到剪贴板：127.0.0.1 属于安全上下文，clipboard 可用；失败就静默（不弹无意义报错）
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(label)
      window.setTimeout(() => setCopied(''), 1600)
    } catch {
      setCopied('')
    }
  }

  const port = window.location.port || '8765'
  const active = TABS.find((t) => t.id === tab) || TABS[0]
  const statusText = healthy === null ? '检测中…' : healthy ? '运行中' : '不可用'

  return (
    <div className="sp-shell">
      <aside className="sp-side">
        <button
          type="button"
          className="sp-back"
          title="返回文档库"
          onClick={() => {
            window.location.hash = '#/'
          }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14.5 6 8.5 12l6 6" />
          </svg>
          返回
        </button>
        <p className="sp-side-title">设置</p>
        <nav className="sp-menu" aria-label="设置分类">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tab === t.id ? 'sp-tab active' : 'sp-tab'}
              aria-current={tab === t.id ? 'page' : undefined}
              onClick={() => setTab(t.id)}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <div className="sp-body">
        <header className="sp-head">
          <h1>{active.title}</h1>
          <p>{active.desc}</p>
        </header>

        {msg && (
          <div className={msg.type === 'ok' ? 'banner info sp-banner' : 'banner error sp-banner'}>
            <span style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</span>
            <button className="link" onClick={() => setMsg(null)}>
              知道了
            </button>
          </div>
        )}

        {tab === 'model' && (
          <div className="sp-cols">
            <div className="sp-col-main">
              <section className="card sp-card">
                <h2>模型提供方配置</h2>
                <p className="sp-card-desc">{current.note}</p>

                <div className="sp-field">
                  <span className="sp-label">供应商</span>
                  <div className="sp-presets" role="group" aria-label="供应商">
                    {PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={preset === p.id ? 'sp-preset active' : 'sp-preset'}
                        title={p.note}
                        aria-label={p.label}
                        aria-pressed={preset === p.id}
                        onClick={() => pickPreset(p.id)}
                      >
                        <i className="sp-radio" />
                        <span>{p.short}</span>
                        {p.local && <em className="sp-local">本地</em>}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="sp-field">
                  <span className="sp-label">{provider === 'ollama' ? '服务地址' : 'Base URL'}</span>
                  <input
                    className="sp-input"
                    value={baseUrl}
                    onChange={(e) => (provider === 'ollama' ? setOllamaBase(e.target.value) : setDeepseekBase(e.target.value))}
                    placeholder={current.base || 'https://your-gateway/v1'}
                    spellCheck={false}
                  />
                </label>

                {provider === 'ollama' ? (
                  <label className="sp-field">
                    <span className="sp-label">模型准备</span>
                    <input
                      className="sp-input mono"
                      value={`ollama pull ${ollamaModel || 'qwen2.5:7b'}`}
                      readOnly
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <em className="sp-hint">先在本机拉取模型再回到这里保存；服务地址默认 127.0.0.1:11434，不需要 Key。</em>
                  </label>
                ) : (
                  <label className="sp-field">
                    <span className="sp-label">
                      API Key
                      <span className={keySet ? 'badge b-done' : 'badge b-idle'}>{keySet ? '已配置' : '未配置'}</span>
                    </span>
                    <span className="sp-input-wrap">
                      <input
                        className="sp-input"
                        type={showKey ? 'text' : 'password'}
                        value={deepseekKey}
                        onChange={(e) => setDeepseekKey(e.target.value)}
                        placeholder={keySet ? '已保存，留空掩码即不修改' : preset === 'custom' ? '可留空（网关不校验时）' : 'sk-...'}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="sp-eye"
                        aria-label={showKey ? '隐藏 Key' : '显示 Key'}
                        title={showKey ? '隐藏' : '显示'}
                        onClick={() => setShowKey((v) => !v)}
                      >
                        {showKey ? (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                            <path d="M3.6 12s3.3-5.2 8.4-5.2c5.1 0 8.4 5.2 8.4 5.2s-3.3 5.2-8.4 5.2c-5.1 0-8.4-5.2-8.4-5.2Z" />
                            <circle cx="12" cy="12" r="2.6" />
                            <path d="M4.6 4.6l14.8 14.8" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                            <path d="M3.6 12s3.3-5.2 8.4-5.2c5.1 0 8.4 5.2 8.4 5.2s-3.3 5.2-8.4 5.2c-5.1 0-8.4-5.2-8.4-5.2Z" />
                            <circle cx="12" cy="12" r="2.6" />
                          </svg>
                        )}
                      </button>
                    </span>
                    <em className="sp-hint">保存在本机 data/docgraph.db，Windows DPAPI 密文存储，不会出现在日志里。</em>
                  </label>
                )}

                <div className="sp-divider" />

                <div className="sp-subhead">
                  <h3>模型选择</h3>
                  <button className="btn sm" type="button" onClick={refreshModels} disabled={mLoading || busy !== ''}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 12a8 8 0 1 1-2.6-5.9M20 4.5V10h-5.4" />
                    </svg>
                    {mLoading ? '拉取中…' : '刷新可用模型'}
                  </button>
                </div>

                <label className="sp-field">
                  <span className="sp-label">模型名</span>
                  <span className="sp-input-wrap">
                    <input
                      className="sp-input"
                      value={modelName}
                      onChange={(e) => (provider === 'ollama' ? setOllamaModel(e.target.value) : setDeepseekModel(e.target.value))}
                      placeholder={current.model || '任意模型 ID，如 my-model-32b'}
                      spellCheck={false}
                    />
                    <span className="sp-suffix">可自定义</span>
                  </span>
                </label>

                <div className="sp-field">
                  <span className="sp-label">
                    可用模型
                    {models.length > 0 && <span className="count">{models.length}</span>}
                  </span>
                  {mErr ? (
                    <em className="sp-hint err">{mErr}</em>
                  ) : models.length === 0 ? (
                    <em className="sp-hint">
                      {mLoading
                        ? '正在读取当前配置可用的模型清单…'
                        : provider === 'ollama' || keySet
                          ? '还没有取到清单，点右上「刷新可用模型」；也可以直接在「模型名」里手填。'
                          : '尚未配置 API Key，配好 Key 后可以拉取清单；也可以直接在「模型名」里手填。'}
                    </em>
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
                  <em className="sp-hint">
                    {provider === 'deepseek'
                      ? '清单来自当前 Base URL 的 /models 返回，只作参考 —— 点一下快速填入，也可以手填任意 ID。'
                      : '清单来自本机 Ollama /api/tags，同样可以手填任意已拉取的模型名。'}
                  </em>
                </div>

                <div className="sp-foot">
                  <span className="sp-foot-note">
                    <i className={msg?.type === 'ok' ? 'sp-dot ok' : msg?.type === 'err' ? 'sp-dot bad' : 'sp-dot idle'} />
                    {msg ? msg.text.split('\n')[0] : '保存后立即生效；测试会先用当前配置发一次最小请求，失败自动重试 3 次。'}
                  </span>
                  <div className="sp-actions">
                    <button className="btn" onClick={test} disabled={busy !== ''} type="button">
                      {busy === 'test' ? '测试中…' : '保存并测试连接'}
                    </button>
                    <button className="btn primary" onClick={() => save()} disabled={busy !== ''} type="button">
                      {busy === 'save' ? '保存中…' : '保存'}
                    </button>
                  </div>
                </div>
              </section>
            </div>

            <aside className="sp-col-side">
              <section className="card sp-card">
                <h2>运行与存储概览</h2>
                <div className="sp-kv">
                  <div>
                    <span>服务状态</span>
                    <b>
                      <span className={healthy ? 'sp-pill ok' : 'sp-pill bad'}>
                        {statusText}
                        {healthy ? ` · 端口 ${port}` : ''}
                      </span>
                    </b>
                  </div>
                  <div>
                    <span>数据目录</span>
                    <b className="sp-inline">
                      <code>data/</code>（exe 同目录）
                      <button
                        type="button"
                        className="sp-icon-btn"
                        title="复制"
                        aria-label="复制数据目录说明"
                        onClick={() => copy('data/（exe 同目录）', 'dir')}
                      >
                        {copied === 'dir' ? (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M4.8 12.4l4.4 4.4 9.6-9.6" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="8.4" y="8.4" width="11" height="11" rx="2.2" />
                            <path d="M15.6 5.6a2 2 0 0 0-2-2H6.4a2.2 2.2 0 0 0-2.2 2.2v7.2a2 2 0 0 0 2 2" />
                          </svg>
                        )}
                      </button>
                    </b>
                  </div>
                  <div>
                    <span>加密方式</span>
                    <b>Windows DPAPI 密文存储</b>
                  </div>
                  <div className="wrap">
                    <span>隐私承诺</span>
                    <b>仅发送待分析文本切片，原文件不离本机</b>
                  </div>
                </div>
              </section>

              <section className="card sp-card">
                <h2>连接排查指南</h2>
                <div className="sp-rules">
                  <details open>
                    <summary>报 404：Base URL 路径差异</summary>
                    <p>
                      DeepSeek 填根路径；智谱 <code>/api/paas/v4</code>；豆包 <code>/api/v3</code>；其余多为 <code>/v1</code>。
                    </p>
                  </details>
                  <details>
                    <summary>报 401 / 403：Key 权限或过期</summary>
                    <p>Key 复制不完整、已过期，或该 Key 没有这个模型的权限；重新生成后覆盖保存。</p>
                  </details>
                  <details>
                    <summary>报模型不存在：刷新或检查拼写</summary>
                    <p>
                      点「刷新可用模型」看清单，或检查模型名拼写；Ollama 需先 <code>ollama pull</code>。
                    </p>
                  </details>
                  <details>
                    <summary>TLS 握手 / EOF：网络或代理干扰</summary>
                    <p>多是线路抖动或代理干扰，换网络或开关代理后重试；代理软件有时会截断 SSE 长连接。</p>
                  </details>
                </div>
              </section>
            </aside>
          </div>
        )}

        {tab === 'data' && (
          <div className="sp-grid2">
            <section className="card sp-card">
              <h2>文件存在哪里</h2>
              <ul className="tip-list">
                <li>
                  文档、切片、版本与图表都落在 exe 同目录 <code>data/</code>（<code>docgraph.db</code> + <code>files/</code>），不上传第三方。
                </li>
                <li>
                  数据库是 SQLite（WAL 模式），正在写入时被复制可能拿到半截数据，建议先退出程序再复制。
                </li>
              </ul>
            </section>

            <section className="card sp-card">
              <h2>什么会离开本机</h2>
              <ul className="tip-list">
                <li>只有待分析的文本切片会发给模型服务，原文件与全文不会离开本机。</li>
                <li>测试连接只发一次最小请求（一句话），不会带上任何文档内容。</li>
                <li>GitHub / 内网中转等自定义网关，数据会到你填的那个地址，注意别把内网文档发到公网服务。</li>
              </ul>
            </section>

            <section className="card sp-card">
              <h2>Key 怎么保护</h2>
              <ul className="tip-list">
                <li>API Key 用 Windows DPAPI 加密后存储，换 Windows 账户或拷走数据库都解不开。</li>
                <li>界面上只回显掩码，日志里不会出现明文。</li>
              </ul>
            </section>

            <section className="card sp-card">
              <h2>迁移与备份</h2>
              <ul className="tip-list">
                <li>
                  换机器时复制整个 <code>data/</code> 目录即可迁移；换账户则需在新机器重新填一次 Key。
                </li>
                <li>删库不删文件会留下孤儿文件，正常卸载前先在「文档库」里删掉文档即可。</li>
              </ul>
            </section>
          </div>
        )}

        {tab === 'service' && (
          <div className="sp-grid2">
            <section className="card sp-card">
              <h2>运行状态</h2>
              <div className="sp-kv">
                <div>
                  <span>服务状态</span>
                  <b>
                    <span className={healthy ? 'sp-pill ok' : 'sp-pill bad'}>{statusText}</span>
                  </b>
                </div>
                <div>
                  <span>访问地址</span>
                  <b className="sp-inline">
                    <code>http://127.0.0.1:{port}</code>
                    <button
                      type="button"
                      className="sp-icon-btn"
                      title="复制地址"
                      aria-label="复制访问地址"
                      onClick={() => copy(`http://127.0.0.1:${port}`, 'url')}
                    >
                      {copied === 'url' ? (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M4.8 12.4l4.4 4.4 9.6-9.6" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="8.4" y="8.4" width="11" height="11" rx="2.2" />
                          <path d="M15.6 5.6a2 2 0 0 0-2-2H6.4a2.2 2.2 0 0 0-2.2 2.2v7.2a2 2 0 0 0 2 2" />
                        </svg>
                      )}
                    </button>
                  </b>
                </div>
                <div>
                  <span>进程号</span>
                  <b>{pid || '—'}</b>
                </div>
                <div>
                  <span>程序版本</span>
                  <b>{version ? `v${version}` : '—'}</b>
                </div>
              </div>
            </section>

            <section className="card sp-card">
              <h2>目录结构</h2>
              <pre className="sp-tree">{`data/
├─ docgraph.db    文档、切片、任务、版本、图表
├─ docgraph.db-wal / -shm   SQLite 运行时文件
├─ files/         上传的原文件（按哈希存放）
└─ logs/docgraph.log   运行日志`}</pre>
              <p className="sp-hint">整个 data/ 一起拷走就能换机器；只用 data/docgraph.db 不带 files/ 会丢原文件。</p>
            </section>

            <section className="card sp-card">
              <h2>常见操作</h2>
              <ul className="tip-list">
                <li>
                  换端口：关掉控制台窗口（或按 Ctrl+C）退出后，用 <code>docgraph.exe -port 8800</code> 重新启动。
                </li>
                <li>正常退出：按 Ctrl+C 或直接关掉控制台窗口；下次启动会把中断的任务标成失败，不会卡在「分析中」。</li>
                <li>再次打开界面：双击 exe 即可，已在运行时会直接打开浏览器，不会起第二个进程。</li>
              </ul>
            </section>
          </div>
        )}
      </div>
    </div>
  )
}