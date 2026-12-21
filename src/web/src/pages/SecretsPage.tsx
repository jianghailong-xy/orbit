import { useState, type JSX, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { SettingsHeader } from '../components/settings';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { Dialog } from '../components/ui/Dialog';
import { Input } from '../components/ui/Input';
import { PasswordInput } from '../components/ui/PasswordInput';
import { Spinner } from '../components/ui/Spinner';
import { TableFrame } from '../components/ui/Table';
import {
  copies,
  createSavedSecret,
  dayAndTime,
  dayOf,
  deleteSavedSecret,
  deliveryLines,
  endReasonLabel,
  exposedName,
  grantChip,
  grantView,
  isLive,
  lastUsedWhen,
  machineName,
  replaceSavedSecret,
  revokeGrant,
  savedSecretsQuery,
  secretGrantsQuery,
  shortWhen,
  type SavedSecret,
  type SecretGrant,
} from '../lib/accountSecrets';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import './SecretsPage.css';

const ALL = '';

/**
 * Settings → Secrets: every copy of a secret the owner handed to an agent, on which machine and why it is (still)
 * there, and the saved secrets "Use saved" offers. Values are write-only: the page never shows one, and asks for one
 * only in Add and Replace, which the owner types (a value must never pass through an agent).
 */
export function SecretsPage(): JSX.Element {
  const { t, segments } = useLocale();
  const qc = useQueryClient();
  const grantsQ = useQuery(secretGrantsQuery());
  const savedQ = useQuery(savedSecretsQuery());
  const [machine, setMachine] = useState(ALL);
  const [showRemoved, setShowRemoved] = useState(false);
  const [adding, setAdding] = useState(false);
  const [replacing, setReplacing] = useState<SavedSecret | null>(null);
  const [deleting, setDeleting] = useState<SavedSecret | null>(null);
  const now = Date.now();

  const grants = grantsQ.data?.grants ?? [];
  const saved = savedQ.data?.secrets ?? [];
  const live = grants.filter(isLive);
  const unconfirmed = grants.filter((grant) => grantView(grant) === 'UNCONFIRMED');
  // A copy whose removal was never confirmed stays in view: it is the one that may still be on a machine.
  const listed = grants.filter((grant) => showRemoved || isLive(grant) || grantView(grant) === 'UNCONFIRMED');
  const machines = [...new Set(listed.map((grant) => machineName(grant, t)))];
  const shown = machine === ALL ? listed : listed.filter((grant) => machineName(grant, t) === machine);

  const refresh = () => void qc.invalidateQueries({ queryKey: ['account-secrets'] });
  const revoke = useEndGrant();

  return (
    <div className="settings-page settings-page--wide secrets-page">
      <SettingsHeader title={t('settings.pageSecrets')} description={t('settings.subtitleSecrets')} />

      <section className="secrets-section" aria-label={t('settings.secretsOnMachinesNow')}>
        <div className="secrets-section-head">
          <h2>{t('settings.secretsOnMachinesNow')}</h2>
          <span className="secrets-count">
            {unconfirmed.length > 0
              ? t('settings.secretsLiveCountAttention', { count: String(live.length), attention: String(unconfirmed.length) })
              : t('settings.secretsLiveCount', { count: String(live.length) })}
          </span>
        </div>
        <p className="secrets-section-note">{t('settings.secretsOnMachinesNote')}</p>
        {unconfirmed.map((grant) => (
          <div key={grant.id} className="secrets-warning" role="alert">
            {renderSegments(
              segments('settings.secretsUnconfirmedWarning', {
                machine: machineName(grant, t),
                label: grant.label,
              }),
              {
                0: (children) => <b>{children}</b>,
                1: (children) => <b>{children}</b>,
              },
            )}
          </div>
        ))}
        <div className="secrets-filters">
          <div className="secrets-chips" role="group" aria-label={t('settings.secretsMachineFilter')}>
            {[ALL, ...machines].map((name) => (
              <button
                key={name || 'all'}
                type="button"
                className={`secrets-chip${machine === name ? ' is-on' : ''}`}
                aria-pressed={machine === name}
                onClick={() => setMachine(name)}
              >
                {name || t('settings.secretsAllMachines')}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`secrets-chip${showRemoved ? ' is-on' : ''}`}
            aria-pressed={showRemoved}
            onClick={() => setShowRemoved((on) => !on)}
          >
            {t('settings.secretsShowRemoved')}
          </button>
        </div>
        {grantsQ.isPending ? (
          <div className="following-empty">
            <Spinner />
          </div>
        ) : grantsQ.isError ? (
          <div className="following-empty">
            {t('settings.secretsCouldNotLoadGrants')} {grantsQ.error.message}{' '}
            <Button size="small" onClick={() => void grantsQ.refetch()}>
              {t('common.retry')}
            </Button>
          </div>
        ) : (
          <GrantsTable grants={shown} now={now} revoke={revoke} />
        )}
      </section>

      <section className="secrets-section" aria-label={t('settings.secretsSavedHeader')}>
        <div className="secrets-section-head">
          <h2>{t('settings.secretsSavedHeader')}</h2>
          <span className="secrets-count">{saved.length}</span>
          <Button variant="primary" size="small" className="secrets-add" onClick={() => setAdding(true)}>
            {t('settings.secretsAddSecret')}
          </Button>
        </div>
        <p className="secrets-section-note">{t('settings.secretsSavedNote')}</p>
        {savedQ.isPending ? (
          <div className="following-empty">
            <Spinner />
          </div>
        ) : savedQ.isError ? (
          <div className="following-empty">
            {t('settings.secretsCouldNotLoadSaved')} {savedQ.error.message}{' '}
            <Button size="small" onClick={() => void savedQ.refetch()}>
              {t('common.retry')}
            </Button>
          </div>
        ) : (
          <SavedTable saved={saved} grants={grants} now={now} onReplace={setReplacing} onDelete={setDeleting} />
        )}
        <p className="secrets-footnote">{t('settings.secretsSavedFootnote')}</p>
      </section>

      {adding && <AddDialog onClose={() => setAdding(false)} onDone={refresh} />}
      {replacing && <ReplaceDialog secret={replacing} onClose={() => setReplacing(null)} onDone={refresh} />}
      {deleting && (
        <DeleteDialog
          secret={deleting}
          grants={live.filter((grant) => grant.savedSecretId === deleting.id)}
          onClose={() => setDeleting(null)}
          onDone={refresh}
        />
      )}
    </div>
  );
}

function Table({ head, empty, children }: { head: string[]; empty: string | null; children: ReactNode }) {
  return (
    <TableFrame>
      <table className="orbit-table secrets-table">
        <thead>
          <tr>
            {head.map((title, index) => (
              <th key={index} scope="col">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {empty !== null ? (
            <tr className="orbit-table-empty">
              <td colSpan={head.length}>
                <div>{empty}</div>
              </td>
            </tr>
          ) : (
            children
          )}
        </tbody>
      </table>
    </TableFrame>
  );
}

/** Revoke a live copy, or Cancel one still waiting for delivery. */
function useEndGrant() {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  return useMutation({
    mutationFn: (grant: SecretGrant) => revokeGrant(grant.id),
    onSuccess: (_, grant) => {
      void qc.invalidateQueries({ queryKey: ['account-secrets'] });
      message.success(
        grant.state === 'PENDING_DELIVERY' ? t('settings.secretsDeliveryCancelled') : t('settings.secretsCopyRevoked'),
        t('settings.secretsCopyOnMachine', { label: grant.label, machine: machineName(grant, t) }),
      );
    },
    onError: (e: Error) => message.error(t('settings.secretsEndCopyFailed'), e.message),
  });
}

/** The On machines now table. */
function GrantsTable({
  grants,
  now,
  revoke,
}: {
  grants: SecretGrant[];
  now: number;
  revoke: ReturnType<typeof useEndGrant>;
}) {
  const { t } = useLocale();
  const endingId = revoke.isPending ? revoke.variables?.id : null;
  const onEnd = (grant: SecretGrant) => revoke.mutate(grant);
  return (
    <Table
      head={[
        t('settings.secretsColSecret'),
        t('settings.secretsColExposedAs'),
        t('settings.secretsColMachine'),
        t('settings.secretsColUsedBy'),
        t('settings.secretsColState'),
        '',
      ]}
      empty={grants.length === 0 ? t('settings.secretsEmptyGrants') : null}
    >
      {grants.map((grant) => (
        <GrantRow key={grant.id} grant={grant} now={now} ending={endingId === grant.id} onEnd={() => onEnd(grant)} />
      ))}
    </Table>
  );
}

function GrantRow({
  grant,
  now,
  ending,
  onEnd,
}: {
  grant: SecretGrant;
  now: number;
  ending: boolean;
  onEnd: () => void;
}) {
  const { t, resolved: locale } = useLocale();
  const view = grantView(grant);
  const chip = grantChip(view, t);
  const kind = grant.taskId ? t('settings.secretsKindTask') : t('settings.secretsKindSession');
  const usedBy = grant.taskId
    ? { to: `/tasks/${encodeId(grant.taskId)}`, title: grant.taskTitle ?? t('settings.secretsUntitledTask') }
    : { to: `/sessions/${encodeId(grant.sessionId)}`, title: grant.sessionTitle ?? t('settings.secretsUntitledSession') };
  const stateLines: { text: string; tone?: 'warn' | 'bad' }[] =
    view === 'ACTIVE'
      ? [{ text: t('settings.secretsExpiresAt', { when: dayAndTime(grant.expiresAt, locale) }) }]
      : view === 'WAITING'
        ? deliveryLines(grant, now, t).map((text) => ({ text, tone: 'warn' as const }))
        : view === 'REMOVING'
          ? [
              ...(grant.endReason ? [{ text: endReasonLabel(grant.endReason, t) }] : []),
              { text: t('settings.secretsWaitingDelete', { machine: machineName(grant, t) }) },
            ]
          : view === 'UNCONFIRMED'
            ? [{ text: t('settings.secretsRunnerDeletedAt', { when: shortWhen(grant.removedAt ?? grant.createdAt, now, locale) }), tone: 'bad' }]
            : [
                {
                  text: t('settings.secretsRemovedAt', {
                    reason: grant.endReason ? endReasonLabel(grant.endReason, t) : t('settings.secretsChipRemoved'),
                    when: shortWhen(grant.removedAt ?? grant.createdAt, now, locale),
                  }),
                },
              ];
  return (
    <tr className={view === 'REMOVED' ? 'secrets-row-ended' : undefined} data-grant={grant.id}>
      <td>
        <div className="secrets-title">{grant.label}</div>
        <div className="secrets-sub">
          {grant.savedSecretId ? t('settings.secretsFromSaved') : t('settings.secretsEnteredOnCard')} ·{' '}
          {shortWhen(grant.createdAt, now, locale)}
        </div>
      </td>
      <td>
        <code className="secrets-exposed">
          {grant.exposure === 'FILE' ? t('settings.secretsExposureFile') : t('settings.secretsExposureEnv')}{' '}
          {exposedName(grant)}
        </code>
      </td>
      <td>
        {machineName(grant, t)}
        {grant.runner.id === null && <span className="secrets-sub">{t('settings.secretsRunnerDeletedTag')}</span>}
      </td>
      <td>
        <Link to={usedBy.to}>{usedBy.title}</Link>
        <div className="secrets-sub">
          {isLive(grant) && view !== 'REMOVING' ? t('settings.secretsEndsWithKind', { kind }) : kind}
        </div>
      </td>
      <td>
        <Badge tone={chip.tone}>{chip.text}</Badge>
        {stateLines.map((line, index) => (
          <div key={index} className={`secrets-sub${line.tone ? ` secrets-${line.tone}` : ''}`}>
            {line.text}
          </div>
        ))}
      </td>
      <td className="secrets-actions">
        {view === 'ACTIVE' && (
          <Button size="small" danger loading={ending} onClick={onEnd}>
            {t('settings.accessTokensRevoke')}
          </Button>
        )}
        {view === 'WAITING' && (
          <Button size="small" loading={ending} onClick={onEnd}>
            {t('common.cancel')}
          </Button>
        )}
      </td>
    </tr>
  );
}

function SavedTable({
  saved,
  grants,
  now,
  onReplace,
  onDelete,
}: {
  saved: SavedSecret[];
  grants: SecretGrant[];
  now: number;
  onReplace: (secret: SavedSecret) => void;
  onDelete: (secret: SavedSecret) => void;
}) {
  const { t, resolved: locale } = useLocale();
  return (
    <Table
      head={[
        t('settings.secretsColLabel'),
        t('settings.secretsColSaved'),
        t('settings.secretsColLastUsed'),
        t('settings.secretsColLiveCopies'),
        '',
      ]}
      empty={saved.length === 0 ? t('settings.secretsEmptySaved') : null}
    >
      {saved.map((secret) => {
        const mine = grants.filter((grant) => grant.savedSecretId === secret.id && isLive(grant));
        const waiting = mine.length > 0 && mine.every((grant) => grant.state === 'PENDING_DELIVERY');
        const { count, runnerNames } = secret.liveCopies;
        return (
          <tr key={secret.id} data-saved={secret.id}>
            <td className="secrets-title">{secret.label}</td>
            <td>{dayOf(secret.createdAt, locale)}</td>
            <td>{lastUsedWhen(secret.lastUsedAt, now, t, locale)}</td>
            <td>
              {count === 0 ? (
                <span className="secrets-sub">{t('settings.secretsNone')}</span>
              ) : (
                `${count} · ${runnerNames.join(', ')}${waiting ? t('settings.secretsWaitingTag') : ''}`
              )}
            </td>
            <td className="secrets-actions">
              <Button size="small" onClick={() => onReplace(secret)}>
                {t('settings.secretsReplace')}
              </Button>
              <Button size="small" danger onClick={() => onDelete(secret)}>
                {t('common.delete')}
              </Button>
            </td>
          </tr>
        );
      })}
    </Table>
  );
}

function AddDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useLocale();
  const message = useToast();
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const add = useMutation({
    mutationFn: () => createSavedSecret(label.trim(), value),
    gcTime: 0,
    onSuccess: () => {
      onDone();
      message.success(t('settings.secretsSavedSuccess'), t('settings.secretsSavedSuccessDetail', { label: label.trim() }));
      onClose();
    },
    onError: (e: Error) => message.error(t('settings.secretsSaveFailed'), e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('settings.secretsAddSecret')}
      description={t('settings.secretsAddDescription')}
      width={460}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={add.isPending} disabled={!label.trim() || !value} onClick={() => add.mutate()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="secrets-form">
        <label className="secrets-field">
          <span>{t('settings.secretsLabelField')}</span>
          <Input
            value={label}
            maxLength={100}
            placeholder={t('settings.secretsLabelPlaceholder')}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label className="secrets-field">
          <span>{t('settings.secretsValueField')}</span>
          <PasswordInput
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('settings.secretsValuePlaceholder')}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      </div>
    </Dialog>
  );
}

function ReplaceDialog({ secret, onClose, onDone }: { secret: SavedSecret; onClose: () => void; onDone: () => void }) {
  const { t } = useLocale();
  const message = useToast();
  const [value, setValue] = useState('');
  const replace = useMutation({
    mutationFn: () => replaceSavedSecret(secret.id, value),
    gcTime: 0,
    onSuccess: () => {
      onDone();
      message.success(
        t('settings.secretsReplacedSuccess'),
        t('settings.secretsReplacedSuccessDetail', { label: secret.label }),
      );
      onClose();
    },
    onError: (e: Error) => message.error(t('settings.secretsReplaceFailed'), e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('settings.secretsReplaceTitle', { label: secret.label })}
      description={t('settings.secretsReplaceDescription')}
      width={460}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={replace.isPending} disabled={!value} onClick={() => replace.mutate()}>
            {t('settings.secretsReplace')}
          </Button>
        </>
      }
    >
      <label className="secrets-field">
        <span>{t('settings.secretsNewValueField')}</span>
        <PasswordInput
          value={value}
          autoComplete="off"
          spellCheck={false}
          placeholder={t('settings.secretsNewValuePlaceholder')}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
    </Dialog>
  );
}

function DeleteDialog({
  secret,
  grants,
  onClose,
  onDone,
}: {
  secret: SavedSecret;
  /** The live copies made from it. */
  grants: SecretGrant[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useLocale();
  const message = useToast();
  const n = secret.liveCopies.count;
  const [revokeCopies, setRevokeCopies] = useState(n > 0);
  const remove = useMutation({
    mutationFn: () => deleteSavedSecret(secret.id, n > 0 && revokeCopies),
    onSuccess: () => {
      onDone();
      message.success(
        t('settings.secretsDeletedSuccess'),
        n > 0 && revokeCopies ? t('settings.secretsDeletedSuccessRevoking', { count: n }) : undefined,
      );
      onClose();
    },
    onError: (e: Error) => message.error(t('settings.secretsDeleteFailed'), e.message),
  });
  const where = secret.liveCopies.runnerNames.join(', ');
  const one = grants.length === 1 ? grants[0] : null;
  const copiesLabel = copies(n, t);
  const revokeLabel = t('settings.secretsAlsoRevokeCopies', { copies: copiesLabel });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('settings.secretsDeleteTitle', { label: secret.label })}
      width={420}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" danger loading={remove.isPending} onClick={() => remove.mutate()}>
            {t('common.delete')}
          </Button>
        </>
      }
    >
      <p className="secrets-dialog-text">
        {n > 0
          ? t('settings.secretsDeleteDescriptionWithCopies', { count: n, where })
          : t('settings.secretsDeleteDescription')}
      </p>
      {n > 0 && (
        <label className="secrets-revoke-choice">
          <Checkbox checked={revokeCopies} onCheckedChange={setRevokeCopies} aria-label={revokeLabel} />
          <span>
            <span>{revokeLabel}</span>
            <span className="secrets-sub">
              {one
                ? t('settings.secretsDeleteOneCopyDetail', {
                    kind: one.taskId ? t('settings.secretsKindTask') : t('settings.secretsKindSession'),
                    title: one.taskTitle ?? one.sessionTitle ?? t(one.taskId ? 'settings.secretsUntitledTask' : 'settings.secretsUntitledSession'),
                    exposed: exposedName(one),
                  })
                : t('settings.secretsDeleteManyCopiesDetail')}
            </span>
          </span>
        </label>
      )}
    </Dialog>
  );
}
