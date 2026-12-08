'use client';
import { useEffect, useId, useRef } from 'react';
import type { ReactNode, ButtonHTMLAttributes } from 'react';

export function Icon({
  name,
  size = 20,
  className = '',
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  return (
    <img
      className={'icon ' + className}
      src={'/icons/' + name + '.svg'}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  );
}
export function Button({
  children,
  icon,
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
}) {
  return (
    <button {...props} className={`button ${variant} ${className}`}>
      {icon && <Icon name={icon} size={18} />} {children}
    </button>
  );
}
const statuses: Record<string, [string, string]> = {
  draft: ['草稿', 'neutral'],
  review: ['待验收', 'warning'],
  published: ['已发布', 'success'],
  ongoing: ['连载中', 'info'],
  completed: ['已完结', 'success'],
  offline: ['已下架', 'neutral'],
  ready: ['已就绪', 'success'],
  processing: ['处理中', 'info'],
  pending: ['等待处理', 'neutral'],
  queued: ['排队中', 'info'],
  running: ['处理中', 'info'],
  succeeded: ['处理完成', 'success'],
  failed: ['处理失败', 'danger'],
  revoked: ['已打回', 'danger'],
  active: ['正常', 'success'],
  disabled: ['已禁用', 'neutral'],
  enabled: ['已启用', 'success'],
  archived: ['已归档', 'neutral'],
};
export function Badge({
  status,
  label,
}: {
  status: string;
  label?: string | undefined;
}) {
  const [value, tone] = statuses[status] ?? [status, 'neutral'];
  return <span className={'badge ' + tone}>{label ?? value}</span>;
}
export function State({
  loading,
  error,
  empty = false,
  emptyTitle = '这里还没有内容',
  emptyText = '从创建第一部剧目开始，让好故事被看见。',
  retry,
  children,
}: {
  loading?: boolean;
  error?: string;
  empty?: boolean;
  emptyTitle?: string;
  emptyText?: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  if (error)
    return (
      <div className="empty" role="alert">
        <Icon name="circle-alert" size={36} />
        <h3>暂时无法加载</h3>
        <p>{error}</p>
        <Button type="button" variant="secondary" onClick={retry}>
          重新加载
        </Button>
      </div>
    );
  if (loading)
    return (
      <div className="empty" aria-live="polite">
        <span className="spinner" />
        <p>正在加载内容…</p>
      </div>
    );
  if (empty)
    return (
      <div className="empty">
        <Icon name="clapperboard" size={40} />
        <h3>{emptyTitle}</h3>
        <p>{emptyText}</p>
      </div>
    );
  return children;
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const cancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    el.addEventListener('cancel', cancel);
    return () => el.removeEventListener('cancel', cancel);
  }, [onClose]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={'modal ' + (wide ? 'wide' : '')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="关闭"
        >
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="actions">{children}</div>
    </div>
  );
}
export function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={'notice ' + (error ? 'error' : '')}
      role={error ? 'alert' : 'status'}
    >
      {children}
    </div>
  );
}
export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Cover({
  url,
  title,
  className = '',
}: {
  url: string | null;
  title: string;
  className?: string;
}) {
  return url ? (
    <img className={'cover ' + className} src={url} alt={title} />
  ) : (
    <div className={'cover missing ' + className}>
      <Icon name="images" size={24} />
      <span>待添加封面</span>
    </div>
  );
}
