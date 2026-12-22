import { HelpForError } from './help/HelpLearnMore';
import type { ReactNode } from 'react';
import type { AccessToken } from '../api';
import {
  createdViaLabel,
  endedLine,
  fullDate,
  scopeSummary,
  untilLine,
} from '../lib/accessTokens';
import { useLocale, type Translator } from '../lib/locale';
import { cardAgo } from '../lib/cardAgo';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Popconfirm } from './ui/Popconfirm';
import { TableScroll } from './ui/Table';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/** Which workspaces a token reaches: all of them, or those it is confined to. */
function workspacesLine(token: AccessToken, t: Translator['t']): string {
  if (token.workspaceIds.length === 0) return t('settings.accessTokensAllWorkspaces');
  const gone = token.workspaceIds.length - token.workspaces.length;
  const names = token.workspaces.map((workspace) => workspace.name);
  if (gone > 0) names.push(t('settings.accessTokensDeletedWorkspaces', { count: gone }));
  return names.join(', ');
}

/**
 * Personal access tokens as their owner's Settings page and an administrator's Users page both list
 * them (docs/personal-access-token-design.md §9, §11.4): what each can do and where, when it expires —
 * one that never does is marked so — when and from where it was last used, and how it was made.
 * Never the token itself: Orbit does not keep it. Given `onRevoke`, a token that still works can be
 * revoked from its row.
 */
export function AccessTokenTable({
  tokens,
  now,
  onRevoke,
  revokingId,
  emptyText,
}: {
  tokens: readonly AccessToken[];
  now: number;
  onRevoke?: (token: AccessToken) => void;
  /** The token whose revoke is on its way. */
  revokingId?: string | null;
  emptyText: string;
}) {
  const { t, resolved: locale } = useLocale();
  const columns: { title: string; cell: (token: AccessToken) => ReactNode; end?: boolean }[] = [
    {
      title: t('settings.accessTokensColName'),
      cell: (token) => (
        <>
          <div className="access-token-title">{token.name}</div>
          <div className="access-token-sub access-token-hint">orbit_pat_…{token.tokenHint}</div>
        </>
      ),
    },
    {
      title: t('settings.accessTokensColAccess'),
      cell: (token) => (
        <Tooltip content={token.scopes.join(', ')} delay={TEXT_TOOLTIP_DELAY_MS}>
          <span>{scopeSummary(token.scopes, t)}</span>
        </Tooltip>
      ),
    },
    { title: t('settings.accessTokensColWorkspaces'), cell: (token) => workspacesLine(token, t) },
    {
      title: t('settings.accessTokensColExpires'),
      cell: (token) =>
        token.state !== 'ACTIVE' ? (
          <span className="access-token-ended-line">{endedLine(token, t, locale)} <HelpForError object={{ objectKind: 'token', objectId: token.id }} error="token.invalid" /></span>
        ) : token.expiresAt === null ? (
          <Badge tone="warning" className="access-token-never">
            {t('settings.accessTokensNeverExpires')}
          </Badge>
        ) : (
          <>
            <div>{fullDate(token.expiresAt, locale)}</div>
            <div className="access-token-sub">{untilLine(token.expiresAt, now, t)}</div>
          </>
        ),
    },
    {
      title: t('settings.accessTokensColLastUsed'),
      cell: (token) =>
        token.lastUsedAt ? (
          <>
            <div>{cardAgo(token.lastUsedAt, now, t)}</div>
            <Tooltip content={token.lastUsedUserAgent ?? undefined} delay={TEXT_TOOLTIP_DELAY_MS}>
              <div className="access-token-sub">
                {token.lastUsedIp ?? t('settings.accessTokensAddressUnknown')}
              </div>
            </Tooltip>
          </>
        ) : (
          <span className="access-token-sub">{t('settings.accessTokensNeverUsed')}</span>
        ),
    },
    {
      title: t('settings.accessTokensColCreated'),
      cell: (token) => (
        <>
          <div>{fullDate(token.createdAt, locale)}</div>
          <div className="access-token-sub">{createdViaLabel(token.createdVia, t)}</div>
        </>
      ),
    },
  ];
  if (onRevoke) {
    columns.push({
      title: '',
      end: true,
      cell: (token) =>
        token.state === 'ACTIVE' && (
          <Popconfirm
            trigger={
              <Button size="small" danger loading={revokingId === token.id}>
                {t('settings.accessTokensRevoke')}
              </Button>
            }
            title={t('settings.accessTokensRevokeTitle', { name: token.name })}
            description={t('settings.accessTokensRevokeDetail')}
            confirmText={t('settings.accessTokensRevoke')}
            danger
            cancelText={t('common.cancel')}
            onConfirm={() => onRevoke(token)}
          />
        ),
    });
  }
  const end = { textAlign: 'right' } as const;
  return (
    <TableScroll>
      <table className="orbit-table access-token-table">
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index} scope="col" style={column.end ? end : undefined}>
                {column.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {tokens.length === 0 ? (
            <tr className="orbit-table-empty">
              <td colSpan={columns.length}>
                <div>{emptyText}</div>
              </td>
            </tr>
          ) : (
            tokens.map((token) => (
              <tr key={token.id} data-help-error={token.state === 'ACTIVE' ? undefined : 'token.invalid'} className={token.state === 'ACTIVE' ? undefined : 'access-token-ended'}>
                {columns.map((column, index) => (
                  <td key={index} style={column.end ? end : undefined}>
                    {column.cell(token)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </TableScroll>
  );
}
