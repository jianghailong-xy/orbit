import { CheckOutlined, CopyOutlined, DownOutlined, GlobalOutlined, LinkOutlined, LockOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  getShareLink,
  putShareLink,
  turnOffShareLink,
  type ShareCounts,
  type ShareLayer,
  type ShareLink,
  type ShareRootKind,
} from '../api';
import { copyText } from '../lib/clipboard';
import { encodeId } from '../lib/idCodec';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import { EXPIRY_CHOICES, previewUrl, publicLinkUrl, shortDate, viewsLine } from '../lib/shareLinks';
import { useToast } from '../lib/toast';
import { Button, LinkButton } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Dialog } from './ui/Dialog';
import { Menu } from './ui/Menu';
import { Popconfirm } from './ui/Popconfirm';
import { Select } from './ui/Select';
import { Spinner } from './ui/Spinner';
import { SessionGuestsSection } from './SessionGuests';
import { appUrl } from '../lib/accounts';

/** One row of Includes. `layer: null` is the root's own content, which a link always includes.
 *  `warn` marks the row whose detail is a risk, said in amber once the layer is on. `under` names
 *  the layer this one sits under: indented beneath it, and greyed out while it is off, since
 *  nothing below it is shared then. */
interface LayerRow {
  layer: ShareLayer | null;
  name: (t: Translator['t']) => string;
  detail: (t: Translator['t'], counts: ShareCounts | undefined) => string;
  count: (t: Translator['t'], counts: ShareCounts) => string;
  warn?: true;
  under?: ShareLayer;
}

/** The Conversations layer's risk, in the contract's fixed words (§8). */
export const CONVERSATIONS_RISK = englishTranslator.t('settings.shareConversationsRisk');

/** What the dialog says and does for one kind of root (docs/share-links-design.md §1, §8). */
interface RootKindSpec {
  titleKey: 'settings.shareTitleSession' | 'settings.shareTitleTask' | 'settings.shareTitleProject' | 'settings.shareTitleWiki' | 'settings.shareTitleAsk';
  /** Under "Anyone with the link": what a visitor can and cannot do. */
  publicDetailKey: 'settings.sharePublicDetailSession' | 'settings.sharePublicDetailOther';
  layers: readonly LayerRow[];
  /** The signed-in address "Copy link" hands out — never the public one. A session's also opens for its guests. */
  appPath: (id: string) => string;
  /** The reads that show whether this root is shared, refreshed after every change here. */
  shows: readonly QueryKey[];
}

/** The kinds of root this dialog is wired for. */
const ROOT_KINDS: { readonly [K in ShareRootKind]?: RootKindSpec } = {
  SESSION: {
    titleKey: 'settings.shareTitleSession',
    publicDetailKey: 'settings.sharePublicDetailSession',
    layers: [
      {
        layer: null,
        name: (t) => t('settings.shareLayerMessages'),
        detail: (t) => t('settings.shareLayerMessagesDetail'),
        count: (t, counts) => t('settings.shareCountMessages', { count: counts.messages ?? 0 }),
      },
      {
        layer: 'toolOutput',
        name: (t) => t('settings.shareLayerToolOutput'),
        detail: (t) => t('settings.shareLayerToolOutputDetail'),
        count: (t, counts) => t('settings.shareCountCalls', { count: counts.toolCalls ?? 0 }),
      },
    ],
    appPath: (id) => `/sessions/${encodeId(id)}`,
    // The session's detail (header pill, menu) and every list it is a row of (the globe).
    shows: [['session'], ['sessions']],
  },
  TASK: {
    titleKey: 'settings.shareTitleTask',
    publicDetailKey: 'settings.sharePublicDetailOther',
    layers: [
      {
        layer: null,
        name: (t) => t('settings.shareLayerOverview'),
        detail: (t) => t('settings.shareLayerOverviewTaskDetail'),
        count: (t) => t('settings.shareAlways'),
      },
      {
        layer: 'commentsAndFiles',
        name: (t) => t('settings.shareLayerCommentsFiles'),
        detail: (t) => t('settings.shareLayerCommentsFilesDetail'),
        count: (t, counts) =>
          [
            t('settings.shareCountComments', { count: counts.comments ?? 0 }),
            ...(counts.files ? [t('settings.shareCountFiles', { count: counts.files })] : []),
          ].join(' · '),
      },
      {
        layer: 'conversations',
        name: (t) => t('settings.shareLayerConversations'),
        detail: (t) => t('settings.shareConversationsRisk'),
        count: (t, counts) => t('settings.shareCountTranscripts', { count: counts.transcripts ?? 0 }),
        warn: true,
      },
    ],
    appPath: (id) => `/tasks/${encodeId(id)}`,
    // The task panel's ⋯ reads the link under this dialog's own key, which every write here updates.
    shows: [],
  },
  PROJECT: {
    titleKey: 'settings.shareTitleProject',
    publicDetailKey: 'settings.sharePublicDetailOther',
    layers: [
      {
        layer: null,
        name: (t) => t('settings.shareLayerOverview'),
        detail: (t) => t('settings.shareLayerOverviewProjectDetail'),
        count: (t) => t('settings.shareAlways'),
      },
      {
        layer: 'taskPages',
        name: (t) => t('settings.shareLayerTaskPages'),
        detail: (t) => t('settings.shareLayerTaskPagesDetail'),
        count: (t, counts) => t('settings.shareCountTasks', { count: counts.tasks ?? 0 }),
      },
      {
        layer: 'commentsAndFiles',
        name: (t) => t('settings.shareLayerCommentsFiles'),
        detail: (t) => t('settings.shareLayerCommentsFilesDetail'),
        count: (t, counts) =>
          [
            t('settings.shareCountComments', { count: counts.comments ?? 0 }),
            ...(counts.files ? [t('settings.shareCountFiles', { count: counts.files })] : []),
          ].join(' · '),
        under: 'taskPages',
      },
      {
        layer: 'conversations',
        name: (t) => t('settings.shareLayerConversations'),
        // What the transcripts are, then the fixed risk sentence (§8).
        detail: (t, counts) => {
          if (!counts) return t('settings.shareConversationsRisk');
          const runs = counts.runs ?? 0;
          const lead =
            (counts.transcripts ?? 0) > runs
              ? t('settings.shareCountRunsCoordinator', { count: runs })
              : t('settings.shareCountRuns', { count: runs });
          return `${lead}. ${t('settings.shareConversationsRisk')}`;
        },
        count: (t, counts) => t('settings.shareCountTranscripts', { count: counts.transcripts ?? 0 }),
        warn: true,
        under: 'taskPages',
      },
    ],
    appPath: (id) => `/projects/${encodeId(id)}`,
    // The project header's pill reads the link under this dialog's own key, which every write here
    // updates.
    shows: [],
  },
  WIKI: {
    titleKey: 'settings.shareTitleWiki',
    publicDetailKey: 'settings.sharePublicDetailOther',
    layers: [
      {
        layer: null,
        name: (t) => t('settings.shareLayerDocuments'),
        detail: (t) => t('settings.shareLayerDocumentsDetail'),
        count: (t, counts) => t('settings.shareCountDocuments', { count: counts.documents ?? 0 }),
      },
      {
        layer: 'footnotes',
        name: (t) => t('settings.shareLayerFootnotes'),
        // What a footnote shows, then the fixed risk sentence (§8).
        detail: (t) => `${t('settings.shareFootnotesDetail')} ${t('settings.shareConversationsRisk')}`,
        count: (t, counts) => t('settings.shareCountFootnotes', { count: counts.footnotes ?? 0 }),
        warn: true,
      },
    ],
    // A space is addressed by its slug, which the id alone does not give: whoever opens the dialog
    // passes `appPath`, and the Wiki's own route stands in for it otherwise.
    appPath: () => '/wiki',
    // The wiki header's pill reads the link under this dialog's own key, which every write here
    // updates.
    shows: [],
  },
  ASK: {
    titleKey: 'settings.shareTitleAsk',
    publicDetailKey: 'settings.sharePublicDetailSession',
    layers: [
      {
        layer: null,
        name: (t) => t('settings.shareLayerAsk'),
        detail: (t) => t('settings.shareLayerAskDetail'),
        count: (t, counts) => t('settings.shareCountMessages', { count: counts.messages ?? 0 }),
      },
    ],
    appPath: (id) => `/help/questions/${encodeId(id)}`,
    shows: [],
  },
};

/** Whether this dialog can be opened for a root of `kind`. */
export const canShareKind = (kind: ShareRootKind): boolean => ROOT_KINDS[kind] != null;

export const shareLinkQueryKey = (kind: ShareRootKind, id: string) => ['share-links', kind, id] as const;

/**
 * The one Share dialog: Access (Only you / Anyone with the link), the public link and Copy, the
 * layers it includes with how much each holds, the Live line, Expires, and how often it was opened
 * with Preview. Every change is saved as it is made — Done only closes. Turning a link off asks
 * first, since whoever has it loses it at once, and turning it on again makes a new one.
 * docs/share-links-design.md §2, §3, §8; docs/mocks/share-links/03-share-dialog.
 */
export function ShareModal({
  open,
  onClose,
  kind,
  rootId,
  returnFocus,
  appPath,
  guests,
}: {
  open: boolean;
  onClose: () => void;
  kind: ShareRootKind;
  rootId: string;
  /** Where focus goes when the dialog closes, for an opener that does not outlive it (a menu item). */
  returnFocus?: RefObject<HTMLElement | null>;
  /** The root's signed-in address, when its id alone does not make it: a wiki space's is its slug's. */
  appPath?: string;
  /** A session's People who can reply (docs/session-guests-design.md §3): where and how the agent runs a guest's
   *  message, which the section's consequence line says. Without it the dialog has no People section. */
  guests?: { runnerName: string; permissionMode: string };
}) {
  const { t, resolved: locale } = useLocale();
  const spec = ROOT_KINDS[kind];
  const message = useToast();
  const qc = useQueryClient();
  const key = shareLinkQueryKey(kind, rootId);
  const shareQ = useQuery({ queryKey: key, queryFn: () => getShareLink(kind, rootId), enabled: open && !!spec });
  const [confirmOff, setConfirmOff] = useState(false);
  const [copied, setCopied] = useState(false);
  // The duration picked in this sitting, so Expires can say "7 days" rather than only the date.
  const [expiryChoice, setExpiryChoice] = useState<string | null>(null);
  // The turn-off question points at the Access row and gives focus back to its button.
  const accessRow = useRef<HTMLDivElement>(null);
  const accessButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      setConfirmOff(false);
      setCopied(false);
      setExpiryChoice(null);
    }
  }, [open]);

  // Settings → Shared links (exactly that key: this dialog's own read is under the same prefix, and
  // the write just answered with what it would re-read), and wherever the root shows it is shared.
  const refreshShown = () => {
    void qc.invalidateQueries({ queryKey: ['share-links'], exact: true });
    for (const shown of spec?.shows ?? []) void qc.invalidateQueries({ queryKey: shown });
  };
  const putMut = useMutation({
    mutationFn: (body: Parameters<typeof putShareLink>[2]) => putShareLink(kind, rootId, body),
    onSuccess: (link) => {
      qc.setQueryData(key, (old: Awaited<ReturnType<typeof getShareLink>> | undefined) => ({ ...old, link }));
      refreshShown();
    },
    // An empty body is Access → Anyone with the link, the press that turns the link on.
    onError: (e: Error, body) =>
      message.error(
        body.include
          ? t('settings.shareUpdateIncludeFailed')
          : body.expiresAt !== undefined
            ? t('settings.shareUpdateExpiryFailed')
            : t('settings.shareTurnOnFailed'),
        e.message,
      ),
  });
  const offMut = useMutation({
    mutationFn: () => turnOffShareLink(kind, rootId),
    onSuccess: () => {
      qc.setQueryData(key, (old: Awaited<ReturnType<typeof getShareLink>> | undefined) => ({ ...old, link: null }));
      setConfirmOff(false);
      setCopied(false);
      setExpiryChoice(null);
      refreshShown();
    },
    onError: (e: Error) => message.error(t('settings.sharedLinksTurnOffFailed', { count: 1 }), e.message),
  });

  if (!spec) return null;

  // A link past its expiry that nobody has settled yet reads as the ended link it is.
  const link: ShareLink | null = shareQ.data?.link && shareQ.data.link.state !== 'ENDED' ? shareQ.data.link : null;
  const counts = shareQ.data?.counts;
  const busy = putMut.isPending || offMut.isPending;

  const copy = (text: string, done: string) => {
    void copyText(text).then((ok) => {
      if (!ok) {
        message.error(t('settings.sharedLinksCopyFailed'));
        return;
      }
      message.success(done);
      if (link && text === publicLinkUrl(link.token)) setCopied(true);
    });
  };

  const people =
    kind === 'SESSION' && guests ? (
      <SessionGuestsSection sessionId={rootId} runnerName={guests.runnerName} permissionMode={guests.permissionMode} />
    ) : null;

  const access = (
    <>
      <div className="share-access" ref={accessRow}>
        <span className={`share-access-icon${link ? ' is-public' : ''}`} aria-hidden>
          {link ? <GlobalOutlined /> : <LockOutlined />}
        </span>
        <div className="share-access-main">
          <Menu
            disabled={busy}
            popupClassName="share-access-menu"
            items={[
              {
                key: 'private',
                icon: <LockOutlined />,
                textValue: t('settings.shareOnlyYou'),
                selected: !link,
                label: (
                  <AccessOption
                    title={t('settings.shareOnlyYou')}
                    detail={t('settings.shareOnlyYouDetail')}
                    chosen={!link}
                  />
                ),
                onSelect: () => {
                  if (link) setConfirmOff(true);
                },
              },
              {
                key: 'public',
                icon: <GlobalOutlined />,
                textValue: t('settings.shareAnyoneWithLink'),
                selected: !!link,
                label: (
                  <AccessOption
                    title={t('settings.shareAnyoneWithLink')}
                    detail={t('settings.shareAnyoneWithLinkDetail')}
                    chosen={!!link}
                  />
                ),
                onSelect: () => {
                  if (!link) putMut.mutate({});
                },
              },
            ]}
            trigger={
              <button ref={accessButton} type="button" className="share-access-select" aria-label={t('settings.shareAccess')}>
                {link ? t('settings.shareAnyoneWithLink') : t('settings.shareOnlyYou')} <DownOutlined className="share-access-caret" />
              </button>
            }
          />
          <div className="share-access-detail">
            {link
              ? t(spec.publicDetailKey)
              : people
                ? t('settings.sharePrivateWithGuestsDetail')
                : t('settings.sharePrivateDetail')}
          </div>
        </div>
      </div>
      <Popconfirm
        anchor={accessRow}
        open={confirmOff}
        onOpenChange={(next) => {
          if (!next) setConfirmOff(false);
        }}
        title={t('settings.sharedLinksTurnOffTitle')}
        description={t('settings.sharedLinksTurnOffDetail')}
        confirmText={t('settings.sharedLinksTurnOff')}
        cancelText={t('common.cancel')}
        danger
        confirmLoading={offMut.isPending}
        side="bottom"
        align="start"
        returnFocus={accessButton}
        onConfirm={() => offMut.mutate()}
        onCancel={() => setConfirmOff(false)}
      />
    </>
  );

  const expiry = link?.expiresAt ?? null;
  const expiryValue = expiryChoice ?? (expiry ? 'until' : 'never');

  return (
    <Dialog open={open} onClose={onClose} title={t(spec.titleKey)} width={520} className="share-dialog" returnFocus={returnFocus}>
      {shareQ.isPending ? (
        <div className="share-dialog-state">
          <Spinner />
        </div>
      ) : shareQ.isError ? (
        <div className="share-dialog-state">
          {t('settings.shareCouldNotLoad')} {shareQ.error.message}{' '}
          <Button size="small" onClick={() => void shareQ.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : !link ? (
        <>
          {access}
          {people}
          <div className="share-dialog-foot">
            <span className="share-dialog-stat">
              {t('settings.sharedLinksCopyLink')}{' '}
              <span className="share-dialog-muted">
                {people ? t('settings.shareFootGuestsLink') : t('settings.shareFootSelfLink')}
              </span>
            </span>
            <Button
              icon={<LinkOutlined />}
              onClick={() => copy(appUrl(appPath ?? spec.appPath(rootId)), t('settings.sharedLinksLinkCopied'))}
            >
              {t('settings.sharedLinksCopyLink')}
            </Button>
          </div>
        </>
      ) : (
        <>
          {access}
          <div className="share-dialog-url">
            <input
              className="share-dialog-url-input"
              readOnly
              aria-label={t('settings.sharePublicLinkInput')}
              value={publicLinkUrl(link.token)}
              onFocus={(e) => e.target.select()}
            />
            <Button
              variant="primary"
              icon={copied ? <CheckOutlined /> : <CopyOutlined />}
              onClick={() => copy(publicLinkUrl(link.token), t('settings.sharedLinksLinkCopied'))}
            >
              {copied ? t('settings.shareCopied') : t('settings.accessTokensCopy')}
            </Button>
          </div>

          <div className="share-dialog-label">{t('settings.shareIncludes')}</div>
          <div className="share-layers">
            {spec.layers.map((row) => {
              const on = row.layer === null || link.include[row.layer] !== false;
              // Under a layer that is off, this one shares nothing whatever it says: greyed out.
              const idle = row.under !== undefined && link.include[row.under] === false;
              const name = row.name(t);
              const detail = row.detail(t, counts);
              return (
                <div
                  key={row.layer ?? 'root'}
                  className={`share-layer${row.under ? ' is-nested' : ''}${idle ? ' is-idle' : ''}`}
                  data-layer={row.layer ?? 'overview'}
                >
                  <Checkbox
                    className="share-layer-check"
                    checked={on}
                    disabled={row.layer === null || busy || idle}
                    onCheckedChange={(checked) => {
                      const layer = row.layer;
                      if (layer) putMut.mutate({ include: { [layer]: checked } });
                    }}
                  >
                    <span className="share-layer-name">{name}</span>
                    <span className={`share-layer-detail${row.warn && on && !idle ? ' is-warn' : ''}`}>{detail}</span>
                  </Checkbox>
                  <span className="share-layer-count">{counts ? row.count(t, counts) : ''}</span>
                </div>
              );
            })}
          </div>

          <div className="share-dialog-row">
            <span className="share-dialog-key">{t('settings.shareUpdates')}</span>
            <span className="share-dialog-live">
              <i aria-hidden />
              {t('settings.shareLiveLine')}
            </span>
          </div>
          <div className="share-dialog-row">
            <span className="share-dialog-key">{t('settings.shareExpires')}</span>
            <Select
              size="small"
              aria-label={t('settings.shareExpires')}
              className="share-dialog-expiry"
              matchTriggerWidth={false}
              disabled={busy}
              value={expiryValue}
              options={EXPIRY_CHOICES.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
              // A link reopened with an expiry has no duration any more, only the day it stops.
              renderValue={(value, option) =>
                value === 'until' && expiry ? t('settings.shareUntilDate', { date: shortDate(expiry, locale) }) : option?.label ?? value
              }
              onValueChange={(value) => {
                if (value === null) return;
                const days = EXPIRY_CHOICES.find((choice) => choice.value === value)?.days ?? null;
                setExpiryChoice(value);
                putMut.mutate({
                  expiresAt: days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
                });
              }}
            />
            {expiry && expiryValue !== 'until' && (
              <span className="share-dialog-hint">{t('settings.shareStopsWorkingDate', { date: shortDate(expiry, locale) })}</span>
            )}
          </div>

          {people}
          <div className="share-dialog-foot">
            <span className="share-dialog-stat">{viewsLine(link, Date.now(), t)}</span>
            {/* The owner looking at their own link before handing it out is not a visit (?preview=1). */}
            <LinkButton href={previewUrl(link.token)} target="_blank" rel="noopener noreferrer">
              {t('common.preview')} ↗
            </LinkButton>
            <Button variant="primary" onClick={onClose}>
              {t('common.done')}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function AccessOption({ title, detail, chosen }: { title: string; detail: string; chosen: boolean }) {
  return (
    <span className="share-access-option">
      <span className="share-access-option-text">
        <span className="share-access-option-title">{title}</span>
        <span className="share-access-option-detail">{detail}</span>
      </span>
      {chosen && <CheckOutlined className="share-access-option-check" />}
    </span>
  );
}
