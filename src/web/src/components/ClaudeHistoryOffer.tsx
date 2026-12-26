import { CheckCircleOutlined, WarningOutlined } from '@ant-design/icons';
import type { ClaudeHistoryResult } from '../api';
import type { UiLanguage } from '@orbit/shared';
import { renderSegments, useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { Radio, RadioGroup } from './ui/Radio';

/** What to do with the Claude Code conversations already recorded in a directory being taken over. */
export type ImportMode = 'none' | 'latest' | 'all';

/** Transcript sizes, in the one unit the offer states them in. */
export const fmtTranscriptSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const fmtLastActive = (iso: string | undefined, language: UiLanguage): string =>
  iso
    ? new Date(iso).toLocaleString(dateLocales(language), {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—';

/**
 * The offer made when the directory someone is pointing a new workspace at already has Claude Code
 * conversations recorded in it.
 *
 * Three choices, not a checklist. What a person has an opinion about at this moment is *this
 * directory's history* — they are still naming the workspace, and nobody can make two hundred
 * separate decisions there; so consent is asked for at the granularity it can actually be given.
 * That is also why this panel is a fixed height: a directory holding six hundred conversations
 * takes up exactly as much of the form as one holding six.
 *
 * Every number here came from the runner's own scan of its own disk — the control plane cannot see
 * `~/.claude/projects` at all — and the window is the runner's, stated rather than assumed: Claude
 * Code rolls transcripts away on its own schedule, so "all your history" is a promise this cannot
 * make and does not.
 */
export function ClaudeHistoryOffer({
  history,
  value,
  onChange,
}: {
  history: ClaudeHistoryResult;
  value: ImportMode;
  onChange: (mode: ImportMode) => void;
}) {
  const { t, segments, resolved } = useLocale();
  const latest = history.transcripts[0];
  return (
    <>
      <div className="rd-form-section">{t('projects.machineHistoryTitle')}</div>
      <div className="rd-history-panel">
        <div className="rd-path-hint rd-path-ok">
          <CheckCircleOutlined />
          <span>
            {renderSegments(
              segments(
                history.conversations === 1 ? 'projects.machineHistoryFoundOne' : 'projects.machineHistoryFound',
                {
                  conversations: String(history.conversations),
                  days: String(history.windowDays),
                  size: fmtTranscriptSize(history.bytes),
                },
              ),
              { 0: (children) => <b>{children}</b> },
            )}
          </span>
        </div>
        <RadioGroup<ImportMode>
          className="rd-history-choices"
          aria-label={t('projects.machineHistoryTitle')}
          value={value}
          onValueChange={onChange}
        >
          <Radio value="none">
            <span className="rd-history-choice">
              <span className="rd-set-label">{t('projects.machineHistoryNone')}</span>
              <span className="rd-set-desc">
                {t('projects.machineHistoryNoneNote')}
              </span>
            </span>
          </Radio>
          <Radio value="latest">
            <span className="rd-history-choice">
              <span className="rd-set-label">{t('projects.machineHistoryLatest')}</span>
              <span className="rd-set-desc">
                {t('projects.machineHistoryLatestNote', {
                  title: latest?.title || t('settings.sandboxesUntitledConversation'),
                  when: fmtLastActive(latest?.lastActiveAt, resolved),
                  messages: String(latest?.messages ?? 0),
                })}
              </span>
            </span>
          </Radio>
          <Radio value="all">
            <span className="rd-history-choice">
              {/* Counted from the transcripts actually offered, so this number is what pressing it
                  imports — never the directory total when one scan could not carry them all. */}
              <span className="rd-set-label">{t('projects.machineHistoryAll', { count: String(history.transcripts.length) })}</span>
              <span className="rd-set-desc">
                {t('projects.machineHistoryAllNote', { events: String(history.events) })}
              </span>
            </span>
          </Radio>
        </RadioGroup>
        <div className="rd-path-hint rd-path-warn">
          <WarningOutlined />
          <span>
            {t('projects.machineHistoryWarning')}
          </span>
        </div>
      </div>
    </>
  );
}
