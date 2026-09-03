import type { ButtonHTMLAttributes, ReactNode } from 'react'

type ButtonVariant = 'solid' | 'outline' | 'ghost' | 'danger' | 'ai'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  icon?: ReactNode
  children?: ReactNode
}

export function Button({
  variant = 'outline',
  icon,
  children,
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button className={`btn btn-${variant} ${className}`.trim()} {...props}>
      {icon ? <span className="btn-icon">{icon}</span> : null}
      {children ? <span>{children}</span> : null}
    </button>
  )
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  children: ReactNode
  active?: boolean
  danger?: boolean
}

export function IconButton({
  label,
  children,
  active = false,
  danger = false,
  className = '',
  ...props
}: IconButtonProps) {
  return (
    <button
      className={`icon-btn ${active ? 'is-active' : ''} ${danger ? 'is-danger' : ''} ${className}`.trim()}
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
