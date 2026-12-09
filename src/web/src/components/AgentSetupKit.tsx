import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../lib/clipboard';

export type SetupStepState = 'waiting' | 'current' | 'done' | 'warn' | 'later';

/** Copy button with a 1.6s "Copied" reset timer cleaned up on unmount via a ref. */
export function useCopiedState() {
  const [copied, setCopied] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const copy = (key: string, text: string) => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(key);
      clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopied(null), 1600);
    });
  };
  return { copied, copy };
}

/** A sentence to paste into an agent, with a Copy prompt button (shared with Add a machine styling). */
export function AgentPromptBox({
  text,
  copied,
  onCopy,
  label = 'Copy prompt',
  primary = true,
}: {
  text: string;
  copied: boolean;
  onCopy: () => void;
  label?: string;
  primary?: boolean;
}) {
  return (
    <div className="runner-prompt">
      <div className="runner-prompt-text">{text}</div>
      <button className={`runner-copy ${primary ? 'primary' : ''} ${copied ? 'copied' : ''}`} onClick={onCopy} type="button">
        {copied ? <CheckOutlined /> : <CopyOutlined />}
        {copied ? 'Copied' : label}
      </button>
    </div>
  );
}

/** One row in a live setup progress stepper (reuses `.runner-step` visual language). */
export function SetupStep({
  n,
  state,
  title,
  aside,
  children,
}: {
  n: number;
  state: SetupStepState;
  title: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`runner-step ${state}`} data-step={n}>
      <span className="runner-step-dot" aria-hidden>
        {state === 'done' ? <CheckOutlined /> : state === 'warn' ? '!' : state === 'waiting' ? null : n}
      </span>
      <div className="runner-step-body">
        <div className="runner-step-title">{title}</div>
        {children}
      </div>
      {aside && <span className="runner-step-aside">{aside}</span>}
    </div>
  );
}
