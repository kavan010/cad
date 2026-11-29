import { useEffect, useRef, useState, type ReactNode } from 'react';
import { evaluate, formatQuantity, type QuantityKind } from '../core/units';
import { useApp } from '../state/store';
import { Icon, type IconName } from './icons';

/** Numeric input accepting expressions with units ("25", "1in + 3mm", "2*pi"). */
export function ValueInput({
  value,
  kind,
  onCommit,
  min,
  allowNegative = true,
  autoFocus,
  step,
}: {
  value: number;
  kind: QuantityKind;
  onCommit: (v: number) => void;
  min?: number;
  allowNegative?: boolean;
  autoFocus?: boolean;
  step?: number;
}) {
  const units = useApp((s) => s.doc?.units ?? 'mm');
  const fmt = (v: number) => formatQuantity(v, kind, units, false);
  const [text, setText] = useState(fmt(value));
  const [bad, setBad] = useState(false);
  const focused = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focused.current) setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, units]);
  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [autoFocus]);
  const commit = (t = text) => {
    const r = evaluate(t, kind, units);
    if (!r.ok || (!allowNegative && r.value < 0) || (min !== undefined && r.value < min)) {
      setBad(true);
      return false;
    }
    setBad(false);
    onCommit(r.value);
    setText(fmt(r.value));
    return true;
  };
  const bump = (dir: number, big: boolean) => {
    const r = evaluate(text, kind, units);
    const base = r.ok ? r.value : value;
    const st = step ?? (kind === 'angle' ? Math.PI / 180 : kind === 'count' ? 1 : units === 'in' ? 2.54 : 1);
    let nv = base + dir * st * (big ? 10 : 1);
    if (min !== undefined) nv = Math.max(min, nv);
    if (!allowNegative) nv = Math.max(0, nv);
    setText(fmt(nv));
    onCommit(nv);
  };
  return (
    <input
      ref={ref}
      className={`vinput${bad ? ' invalid' : ''}`}
      value={text}
      spellCheck={false}
      onFocus={(e) => {
        focused.current = true;
        e.currentTarget.select();
      }}
      onBlur={() => {
        focused.current = false;
        if (!commit()) {
          setText(fmt(value));
          setBad(false);
        }
      }}
      onChange={(e) => {
        setText(e.target.value);
        setBad(false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          if (commit()) (e.target as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          setText(fmt(value));
          setBad(false);
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          bump(1, e.shiftKey);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          bump(-1, e.shiftKey);
        }
      }}
    />
  );
}

export function TextInput({ value, onCommit, placeholder }: { value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      className="vinput"
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() && text !== value && onCommit(text)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(value);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: { value: T; label: string; icon?: IconName; cls?: string }[];
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div className={`seg ${className ?? ''}`}>
      {options.map((o) => (
        <button key={o.value} className={`${o.value === value ? 'on' : ''} ${o.cls ?? ''}`} onClick={() => onChange(o.value)} title={o.label}>
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div>{children}</div>
    </div>
  );
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Message({ kind, children }: { kind: 'err' | 'warn' | 'info'; children: ReactNode }) {
  return (
    <div className={`msg ${kind}`}>
      <Icon name={kind === 'err' ? 'error' : kind === 'warn' ? 'warning' : 'info'} size={15} />
      <div>{children}</div>
    </div>
  );
}
