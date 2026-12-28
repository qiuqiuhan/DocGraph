import { useEffect } from 'react'
import type { ReactNode } from 'react'

type Props = {
  open: boolean
  title: string
  message: ReactNode
  confirmText?: string
  cancelText?: string
  busyText?: string
  danger?: boolean
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

// 应用内确认弹窗：替代 window.confirm（浏览器原生气泡框又丑又不跟主题走，还会在标题栏露出 127.0.0.1）
export default function ConfirmDialog({
  open,
  title,
  message,
  confirmText = '确定',
  cancelText = '取消',
  busyText = '处理中…',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: Props) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      // 只接管 Esc；Enter 交给按钮自身的默认行为，避免误触危险操作
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!busy) onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onConfirm, onCancel])

  if (!open) return null

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        // 只有点在遮罩本身（不是卡片内部）才当作取消
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
        <h3 id="confirm-title">{title}</h3>
        <p className="modal-msg">{message}</p>
        <div className="modal-actions">
          <button className="btn" type="button" onClick={onCancel} disabled={busy} autoFocus={danger}>
            {cancelText}
          </button>
          <button
            className={danger ? 'btn danger' : 'btn primary'}
            type="button"
            onClick={onConfirm}
            disabled={busy}
            autoFocus={!danger}
          >
            {busy ? busyText : confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}