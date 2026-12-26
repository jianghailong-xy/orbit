import { CheckOutlined, RobotOutlined } from '@ant-design/icons';
import type { JSX } from 'react';
import { useLocale } from '../lib/locale';
import { Tooltip } from './ui/Tooltip';

export interface PageChatButtonProps {
  /** Whether the right-sidebar chat panel is currently open on top. */
  open: boolean;
  /** Opens or closes the panel. */
  onToggle: () => void;
  /** True while a chat turn (or on Drive, a sync or upload) is running. Orthogonal to needsYouCount. */
  working?: boolean;
  /** Items waiting on the owner (chat approvals, pending schedule cards, held Drive changes, failed syncs). */
  needsYouCount?: number;
  /** Unseen background update (e.g. a completed Wiki rewrite). Shown only while closed and needsYouCount === 0. */
  updated?: boolean;
  /** Optional tooltip / accessible status label (e.g. "Working…", "2 need you", "Wiki updated"). */
  label?: string;
  /** Optional accessible label for the amber count badge (defaults to `${count} need you` / `1 needs you`). */
  countLabel?: string;
  className?: string;
  /** Optional surface-specific marker attribute. */
  'data-schedule-chat'?: '';
  'data-wiki-chat'?: '';
  'data-drive-chat'?: '';
}

function buttonState(working: boolean, needsYouCount: number, updated: boolean, open: boolean): 'idle' | 'working' | 'needs_you' | 'updated' {
  if (needsYouCount > 0) return 'needs_you';
  if (working) return 'working';
  if (updated && !open) return 'updated';
  return 'idle';
}

/**
 * The shared right-sidebar Chat toggle across Wiki, Drive, and Scheduled (docs/mocks/page-chat-trigger/01-desktop-board.html).
 *
 * Three orthogonal visual slots:
 * - Container: neutral raised chrome at rest, `--brand-tint` + `--brand` semibold while open (`aria-pressed="true"`).
 * - Leading icon (14px): dual speech bubbles at rest, brand spinner in place while `working` (zero layout shift).
 * - Trailing badge: inline amber count capsule when `needsYouCount > 0`, else green check when `updated && !open`.
 *
 * Below 640px the text label hides so the button fits cleanly in compact mobile top bars with corner-anchored badges.
 */
export function PageChatButton({
  open,
  onToggle,
  working = false,
  needsYouCount = 0,
  updated = false,
  label,
  countLabel,
  className,
  ...rest
}: PageChatButtonProps): JSX.Element {
  const { t } = useLocale();
  const state = buttonState(working, needsYouCount, updated, open);
  const showUpdated = needsYouCount === 0 && updated && !open;
  const badgeAria = countLabel ?? t('common.needsYouCount', { count: needsYouCount });
  const statusLabel = label && label !== 'Chat' && label !== 'Agent' ? label : null;
  const tooltip = statusLabel ?? t(open ? 'projects.scheduledChatHide' : 'projects.scheduledChatButton');
  const ariaLabel = statusLabel ? t('projects.scheduledChatButtonStatus', { status: statusLabel }) : undefined;

  return (
    <Tooltip content={tooltip} side="bottom" align="end">
      <button
        type="button"
        className={['page-chat-btn', open ? 'is-open' : '', working ? 'is-working' : '', className ?? ''].filter(Boolean).join(' ')}
        aria-pressed={open}
        aria-label={ariaLabel}
        data-page-chat-btn=""
        data-state={state}
        data-working={working || undefined}
        onClick={onToggle}
        {...rest}
      >
        {working ? (
          <span className="page-chat-btn-ring" data-chat-ring="" aria-hidden="true" />
        ) : (
          <RobotOutlined className="page-chat-btn-ic" aria-hidden="true" />
        )}
        <span className="page-chat-btn-label">{t('projects.scheduledChatButton')}</span>
        {needsYouCount > 0 ? (
          <span className="page-chat-btn-count" data-chat-count="" aria-label={badgeAria}>
            {needsYouCount > 99 ? '99+' : needsYouCount}
          </span>
        ) : showUpdated ? (
          <span className="page-chat-btn-updated" data-chat-updated="" aria-hidden="true">
            <CheckOutlined />
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}
