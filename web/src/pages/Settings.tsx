import { useEffect, useState } from 'react'
import { api } from '../api'

type Provider = 'deepseek' | 'ollama'

type ModelItem = { id: string; name: string; context_window?: number; max_output_tokens?: number }

function fmtCtx(n?: number) {
  if (!n) return ''
  if (n >= 1000000) return `${Math.round(n / 1048576)}M`
  return n >= 1000 ? `${Math.round(n / 1024)}K` : String(n)
}

export default function Settings() {
  const [provider, setProvider] = useState<Provider>('deepseek')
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
        setProvider((s['model.provider'] as Provider) || 'deepseek')
        setDeepseekBase(s['deepseek.base_url'] || '')
        setDeepseekKey(s['deepseek.api_key'] || '')
        setDeepseekModel(s['deepseek.model'] || '')
        setOllamaBase(s['ollama.base_url'] || '')
        setOllamaModel(s['ollama.model'] || '')
        setKeySet(s['deepseek.api_key_set'] === 'true' || s['deepseek.api_key_set'] === true)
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

  function payload() {
    return {
      'model.provider': provider,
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
      setKeySet(saved['deepseek.api_key_set'] === 'true' || saved['deepseek.api_key_set'] === true)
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
  const providerName = provider === 'deepseek' ? 'DeepSeek 云端' : 'Ollama 本地'
  const baseUrl = provider === 'deepseek' ? deepseekBase : ollamaBase
  const modelName = provider === 'deepseek' ? deepseekModel : ollamaModel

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
                <p className="set-desc">
                  {provider === 'deepseek'
                    ? '调用 DeepSeek 官方 API，只发送待分析的文本切片；未配置 Key 时分析直接报「模型未配置」，不会产出任何编造内容。'
                    : '调用本机 Ollama 服务，请求不出本机；需先启动 ollama 并拉取指令模型（建议 ≥ 7B）。'}
                </p>
              </div>
              <div className="segmented">
                {(['deepseek', 'ollama'] as Provider[]).map((p) => (
                  <button
                    key={p}
                    className={provider === p ? 'seg active' : 'seg'}
                    onClick={() => {
                      setProvider(p)
                      setModels([])
                      setMErr('')
                    }}
                    type="button"
                  >
                    {p === 'deepseek' ? 'DeepSeek' : 'Ollama 本地'}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-divider" />

            {provider === 'deepseek' ? (
              <div className="set-form">
                <label className="set-field">
                  <span>Base URL</span>
                  <input
                    value={deepseekBase}
                    onChange={(e) => setDeepseekBase(e.target.value)}
                    placeholder="https://api.deepseek.com"
                  />
                </label>
                <label className="set-field">
                  <span>
                    模型名 <i className="tag">可自定义</i>
                  </span>
                  <input
                    value={deepseekModel}
                    onChange={(e) => setDeepseekModel(e.target.value)}
                    placeholder="deepseek-flash"
                  />
                </label>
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
                    placeholder={keySet ? '已保存，留空掩码即不修改' : 'sk-...'}
                    autoComplete="off"
                  />
                  <em>从 platform.deepseek.com 的「API Keys」页复制完整 Key；保存后此处只显示掩码，属正常现象。</em>
                </label>
              </div>
            ) : (
              <div className="set-form">
                <label className="set-field">
                  <span>服务地址</span>
                  <input
                    value={ollamaBase}
                    onChange={(e) => setOllamaBase(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                  />
                </label>
                <label className="set-field">
                  <span>
                    模型名 <i className="tag">可自定义</i>
                  </span>
                  <input
                    value={ollamaModel}
                    onChange={(e) => setOllamaModel(e.target.value)}
                    placeholder="qwen2.5:7b"
                  />
                </label>
                <label className="set-field wide">
                  <span>模型准备</span>
                  <input value="ollama pull qwen2.5:7b" readOnly onFocus={(e) => e.currentTarget.select()} />
                  <em>先在本机拉取模型再回到这里保存；服务地址默认 127.0.0.1:11434，不需要 Key。</em>
                </label>
              </div>
            )}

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
                <b>{providerName}</b>
              </div>
              <div>
                <span>API Key</span>
                <b>{keySet ? '已配置' : '未配置'}</b>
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
              <li>报 TLS 握手 / EOF：多是线路抖动或代理干扰，换网络或开关代理后重试。</li>
              <li>报 401：Key 复制不完整、已过期或账户没余额。</li>
              <li>报模型不存在：点「刷新可用模型」看当前 Key / 本机实际可用的清单，或检查模型名拼写；Ollama 需先 <code>ollama pull</code>。</li>
              <li>本机 Ollama 连不上：确认 <code>ollama serve</code> 在跑，地址默认 <code>http://127.0.0.1:11434</code>。</li>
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
                    : keySet || provider === 'ollama'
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
                      onClick={() => (provider === 'deepseek' ? setDeepseekModel(m.id) : setOllamaModel(m.id))}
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
                ? '清单来自当前 Key 在 DeepSeek /models 的返回，只作参考 —— 模型名可以手填任意 ID，自建网关或代理转发的模型同样适用。'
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