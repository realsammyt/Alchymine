"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export const primary = "path-primary";
export const subtle = "path-subtle";
export const underline = "path-link";

export function Mark() {
  return (
    <svg width="36" height="36" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
      <circle cx="20" cy="20" r="16" />
      <circle cx="20" cy="20" r="12" strokeDasharray="1 3.19" />
      <path d="M20 7 10 26h20L20 7Zm-9 12h18M20 0v5m0 30v5M0 20h5m30 0h5" />
      <circle cx="20" cy="19" r="2" fill="currentColor" />
    </svg>
  );
}

export function confirmExit(event: React.MouseEvent<HTMLAnchorElement>) {
  if (!window.confirm("Some changes are only on this page. Leave without keeping a copy?")) {
    event.preventDefault();
  }
}

export function PathHeader({ member, unsaved = false }: { member: boolean; unsaved?: boolean }) {
  const confirmLeave = unsaved ? confirmExit : undefined;
  return (
    <header className="path-header">
      <Link onClick={confirmLeave} href={member ? "/dashboard" : "/"} className="path-brand"><Mark />Alchymine</Link>
      <Link onClick={confirmLeave} className="path-back" href={member ? "/dashboard" : "/"}>
        {member ? "Back to dashboard" : "Back to home"}
      </Link>
    </header>
  );
}

export function PageTitle({ children, focus = true }: { children: ReactNode; focus?: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus({ preventScroll: true });
  }, [focus, children]);
  return <h1 className="path-title" ref={ref} tabIndex={-1}>{children}</h1>;
}

export function Field({
  label, value, onChange, hint, placeholder, optional = false, rows = 2, limit = 360,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  placeholder?: string;
  optional?: boolean;
  rows?: number;
  limit?: number;
}) {
  const id = useId();
  const input = {
    id, value, required: !optional, maxLength: limit, placeholder,
    ref: (el: HTMLInputElement | HTMLTextAreaElement | null) => {
      // Suggestions can fill this field without a native change event.
      el?.setCustomValidity(!optional && value && !value.trim() ? "Enter a few words." : "");
    },
    "aria-describedby": hint ? id + "-hint" : undefined,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onChange(event.currentTarget.value);
    },
  };
  return (
    <div className="path-field">
      <label htmlFor={id}>{label}{optional && <span className="path-optional"> (optional)</span>}</label>
      {hint && <p id={id + "-hint"} className="path-hint">{hint}</p>}
      {rows === 1 ? <input {...input} /> : <textarea {...input} rows={rows} />}
    </div>
  );
}

interface Choice {
  value: string;
  label: string;
  hint?: string;
}

/** Native radios keep the choice reachable as one stop in the tab order. */
export function Choices({
  label, value, options, onChange, custom, large, optional,
}: {
  label: string;
  value: string;
  options: Choice[];
  onChange: (value: string) => void;
  custom?: string;
  large?: boolean;
  optional?: boolean;
}) {
  const name = useId();
  const other = !!value && !options.some((item) => item.value === value);
  const [editing, setEditing] = useState(other);
  const customRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // A step can remount with a draft and no input event.
    customRef.current?.setCustomValidity(value.trim() ? "" : "Enter a few words.");
  }, [editing, value]);
  return (
    <fieldset className="path-choices">
      <legend>{label}</legend>
      <div className={large ? "path-options path-options-large" : "path-options"}>
        {options.map((item) => (
          <label key={item.value}>
            <input
              type="radio"
              className="sr-only peer"
              name={name}
              required={!optional && !editing}
              checked={!editing && value === item.value}
              value={item.value}
              onChange={() => { setEditing(false); onChange(item.value); }}
            />
            <span>
              {large && <i aria-hidden="true" />}
              <span>{item.label}{item.hint && <small>{item.hint}</small>}</span>
            </span>
          </label>
        ))}
      </div>
      {custom && (editing ? (
        <div className="path-field">
          <label htmlFor={name}>{custom}</label>
          <input
            ref={customRef} id={name} maxLength={80} required value={value}
            onChange={e => onChange(e.currentTarget.value)}
          />
        </div>
      ) : (
        <button className={underline} type="button" onClick={() => {
          setEditing(true);
          onChange("");
          requestAnimationFrame(() => customRef.current?.focus());
        }}>
          + {custom}
        </button>
      ))}
    </fieldset>
  );
}

export function Problem({ message, conflict, children }: { message: string; conflict: boolean; children?: ReactNode }) {
  if (!message) return null;
  return (
    <div className="path-problem" role="alert">
      {message}
      {children}
      {conflict && <button className={underline} type="button" onClick={() => window.location.reload()}>Reload saved path</button>}
    </div>
  );
}
