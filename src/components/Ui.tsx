import { Children, useEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Magnet } from 'lucide-react'
import { trackPointerDrag } from '../lib/pointerDrag'

export function AiActionButton({ running = false, compact = false, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { running?: boolean; compact?: boolean }) {
  return <button type="button" className={`transport-ai-align ${running ? 'is-running' : ''} ${compact ? 'is-compact' : ''}`} aria-busy={running} {...props} />
}

export function LyricProgressHeading({ completed, total }: { completed: number; total: number }) {
  return <div className="lyric-progress-heading"><h3>歌词行</h3><span aria-label={`共 ${total} 行，已完成 ${completed} 行`}>{completed} / {total} 已完成</span></div>
}

export function TimelineSnapToggle({ checked, onToggle, interval = 10 }: { checked: boolean; onToggle: () => void; interval?: number }) {
  return <button type="button" className="timeline-snap-toggle" role="switch" aria-checked={checked}
    title={checked ? `关闭 ${interval} ms 时间线吸附` : '开启时间线吸附'} onClick={onToggle}>
    <Magnet size={14} /><span>吸附</span><span className="toggle-track" aria-hidden="true" />
  </button>
}

export function TimelineRangeNavigator({ startLabel, endLabel, start, span, onDrag }: {
  startLabel: string; endLabel: string; start: number; span: number
  onDrag: (event: ReactPointerEvent<HTMLDivElement | HTMLButtonElement>, mode: 'pan' | 'start' | 'end') => void
}) {
  return <div className="timeline-range-navigator">
    <div className="range-time-labels"><span>{startLabel}</span><span>{endLabel}</span></div>
    <div className="range-track"><div className="range-selection" style={{ left: `${start * 100}%`, width: `${span * 100}%` }} onPointerDown={event => onDrag(event, 'pan')}>
      <button className="range-edge is-start" onPointerDown={event => onDrag(event, 'start')} aria-label="调整显示范围起点" />
      <button className="range-edge is-end" onPointerDown={event => onDrag(event, 'end')} aria-label="调整显示范围终点" />
    </div></div>
  </div>
}

type ButtonVariant = 'solid' | 'outline' | 'ghost' | 'danger' | 'ai'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'default' | 'touch'
  variant?: ButtonVariant
  icon?: ReactNode
  children?: ReactNode
}

export function Button({
  variant = 'outline',
  size = 'default',
  icon,
  children,
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button className={`btn btn-${variant} ${size === 'touch' ? 'control-touch' : ''} ${className}`.trim()} {...props}>
      {icon ? <span className="btn-icon">{icon}</span> : null}
      {children ? <span>{children}</span> : null}
    </button>
  )
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'default' | 'touch'
  label: string
  children: ReactNode
  active?: boolean
  danger?: boolean
}

export function IconButton({
  label,
  size = 'default',
  children,
  active = false,
  danger = false,
  className = '',
  ...props
}: IconButtonProps) {
  return (
    <button
      className={`icon-btn ${size === 'touch' ? 'control-touch' : ''} ${active ? 'is-active' : ''} ${danger ? 'is-danger' : ''} ${className}`.trim()}
      aria-label={label}
      title={label}
      {...props}
    >
      {children}
    </button>
  )
}

export function SectionHeading({
  eyebrow,
  title,
  action,
}: {
  eyebrow: string
  title: string
  action?: ReactNode
}) {
  return (
    <div className="section-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h2>{title}</h2>
      </div>
      {action}
    </div>
  )
}

export function StatusDot({ tone = 'neutral' }: { tone?: 'neutral' | 'good' | 'ai' | 'warn' }) {
  return <span aria-hidden="true" className={`status-dot status-${tone}`} />
}

export function SegmentedControl<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return <div className="segmented-control ui-segments" role="group" aria-label={label}>
    {options.map((option) => <button key={option.value} type="button"
      className={value === option.value ? 'is-active' : ''}
      aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}

// Keep both views mounted so an exit reverses the entry and local edits survive a switch.
export function ModePanel({ active, children, className = '' }: { active: boolean; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { if (ref.current) ref.current.inert = !active }, [active])
  return <div ref={ref} className={`mode-panel ${active ? 'is-open' : ''} ${className}`} aria-hidden={!active}>
    <div className="mode-panel-inner">{children}</div>
  </div>
}

export function ContextMenu({ position, label, onClose, children }: {
  position: { x: number; y: number } | null
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const previous = useRef({ x: 0, y: 0 })
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  if (position) previous.current = position
  useEffect(() => {
    const menu = ref.current
    if (!menu) return
    menu.inert = !position
    if (!position) return
    const trigger = document.activeElement as HTMLElement | null
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(4, Math.min(position.x, innerWidth - rect.width - 4))}px`
    menu.style.top = `${Math.max(4, Math.min(position.y, innerHeight - rect.height - 4))}px`
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const outside = (event: PointerEvent) => { if (!menu.contains(event.target as Node)) closeRef.current() }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeRef.current(); trigger?.focus() }
      if (event.key === 'Tab') closeRef.current()
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation()
        const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus()
      }
    }
    window.addEventListener('pointerdown', outside, true)
    menu.addEventListener('keydown', keydown)
    return () => { window.removeEventListener('pointerdown', outside, true); menu.removeEventListener('keydown', keydown) }
  }, [position])
  return createPortal(<div ref={ref} className={`lyric-context-menu ${position ? 'is-open' : ''}`}
    style={{ left: previous.current.x, top: previous.current.y }} role="menu" aria-label={label} aria-hidden={!position}>{children}</div>, document.body)
}

export function PrecisionWorkspace({ split, onSplit, children }: { split: number; onSplit: (value: number) => void; children: ReactNode }) {
  const layout = useRef<HTMLDivElement>(null)
  const cancel = useRef<(() => void) | null>(null)
  useEffect(() => () => cancel.current?.(), [])
  const panels = Children.toArray(children)
  return <div ref={layout} className="precision-layout" style={{ gridTemplateColumns: `minmax(0, ${split}fr) 6px minmax(280px, ${100 - split}fr)` }}>
    {panels[0]}
    <div className="precision-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="调整时间线与歌词列表宽度" aria-valuemin={35} aria-valuemax={74} aria-valuenow={Math.round(split)}
      onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); onSplit(Math.max(35, Math.min(74, split + (event.key === 'ArrowLeft' ? -1 : 1)))) } }}
      onPointerDown={event => {
        if (event.button !== 0 || !layout.current) return
        event.preventDefault()
        cancel.current?.()
        const rect = layout.current.getBoundingClientRect()
        const cursor = document.body.style.cursor
        document.body.style.cursor = 'col-resize'
        cancel.current = trackPointerDrag(event.pointerId, move => onSplit(Math.max(35, Math.min(74, (move.clientX - rect.left) / Math.max(1, rect.width) * 100))), () => { document.body.style.cursor = cursor; cancel.current = null })
      }} />
    {panels[1]}
  </div>
}
