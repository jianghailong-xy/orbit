import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { WATCH_LIMITS, type WatchAction, type WatchTargetKind, type WatchView } from '@orbit/shared';
import { sessionSearchQuery, watchesQuery } from '../lib/queries';
import { useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import { useSearchText } from '../lib/useSearchText';
import { compatibleUuid } from '../lib/uuid';
import {
  DEFAULT_LEAF,
  LEAF_COPY,
  TTL_CHOICES,
  createWatch,
  createWatchBody,
  leavesFor,
  sameResourceId,
  watchErrorMessage,
  type ConditionChoice,
} from '../lib/watches';
import { WatchTargetLink } from './WatchParts';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Combobox } from './ui/Combobox';
import { Dialog } from './ui/Dialog';
import { Radio, RadioGroup } from './ui/Radio';

/** How many targets the dialog names before "+N more". */
const SHOWN_TARGETS = 6;

/**
 * Follow: create a watch. It asks the three things a watch is — what to wait for, what to do then,
 * and until when — over the targets Follow was pressed on.
 */
export function WatchEditorModal({
  targets,
  onClose,
}: {
  targets: readonly { kind: WatchTargetKind; id: string }[];
  onClose: () => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const kinds = [...new Set(targets.map((target) => target.kind))];
  const kind = kinds.length === 1 ? kinds[0] : null;
  const several = targets.length > 1;
  const [choice, setChoice] = useState<ConditionChoice | null>(() =>
    kind ? { leaf: DEFAULT_LEAF[kind], aggregation: 'ALL' } : null,
  );
  const [action, setAction] = useState<WatchAction>('NOTIFY_USER');
  const [observer, setObserver] = useState<string | undefined>();
  const [ttl, setTtl] = useState<number>(WATCH_LIMITS.defaultTtlSeconds);
  const [error, setError] = useState<string | null>(null);
  // One key per dialog: a retried Follow returns the watch the first press made.
  const [idempotencyKey] = useState(compatibleUuid);

  const save = useMutation({
    mutationFn: (): Promise<WatchView> =>
      createWatch(
        createWatchBody({
          targets,
          choice: choice!,
          action,
          observerSessionId: observer,
          ttlSeconds: ttl,
          idempotencyKey,
        }),
      ),
    onSuccess: (saved) => {
      if (saved?.id) {
        qc.setQueryData<WatchView[]>(watchesQuery().queryKey, (rows) =>
          rows?.some((row) => row.id === saved.id)
            ? rows.map((row) => (row.id === saved.id ? saved : row))
            : rows && [saved, ...rows],
        );
      }
      void qc.invalidateQueries({ queryKey: watchesQuery().queryKey });
      toast.success(t(saved?.state === 'MATCHED' ? 'projects.watchEditorAlreadyTrue' : 'projects.watchEditorFollowing'));
      onClose();
    },
    onError: (err) => setError(watchErrorMessage(err, t)),
  });

  const canSave = !!choice && (action === 'NOTIFY_USER' || !!observer);
  const noun = t(
    kind === 'SESSION' ? 'projects.watchNounSession' : kind === 'TASK' ? 'projects.watchNounTask' : 'projects.watchNounTarget',
    { count: targets.length },
  );

  return (
    <Dialog
      open
      title={several
        ? t('projects.watchEditorTitleMany', { count: String(targets.length), noun })
        : t('projects.watchEditorTitle', { noun })}
      onClose={onClose}
      className="watch-editor-dialog"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!canSave}
            loading={save.isPending}
            onClick={() => {
              setError(null);
              save.mutate();
            }}
          >
            {t('projects.watchFollow')}
          </Button>
        </>
      }
    >
      <div className="watch-editor">
        <div className="watch-editor-field">
          <div className="watch-editor-label">{t('sessions.transcriptTasksWatching')}</div>
          <div className="watch-targets">
            {targets.slice(0, SHOWN_TARGETS).map((target) => (
              <WatchTargetLink key={`${target.kind}:${target.id}`} kind={target.kind} id={target.id} />
            ))}
            {targets.length > SHOWN_TARGETS && (
              <span className="watch-muted">{t('common.moreCount', { count: String(targets.length - SHOWN_TARGETS) })}</span>
            )}
          </div>
        </div>

        <div className="watch-editor-field">
          <div className="watch-editor-label">
            {t('projects.watchEditorWaitUntil', { noun })}
          </div>
          {!kind || !choice ? (
            <div className="watch-editor-fixed">{t('projects.watchEditorNoShared')}</div>
          ) : (
            <>
              {several && (
                <RadioGroup
                  className="watch-editor-aggregation"
                  variant="button"
                  size="small"
                  value={choice.aggregation}
                  onValueChange={(value) =>
                    setChoice({
                      ...choice,
                      aggregation: value,
                      orAnyFails: value === 'ALL' && choice.orAnyFails,
                    })
                  }
                >
                  <Radio value="ALL">{t('projects.watchEditorAll', { count: String(targets.length) })}</Radio>
                  <Radio value="ANY">{t('projects.watchEditorAny')}</Radio>
                </RadioGroup>
              )}
              <RadioGroup
                className="watch-editor-options"
                value={choice.leaf}
                onValueChange={(value) =>
                  setChoice({
                    ...choice,
                    leaf: value,
                    orAnyFails: value !== 'TASK_FAILED' && choice.orAnyFails,
                  })
                }
              >
                {leavesFor(kind).map((leaf) => (
                  <Radio key={leaf} value={leaf}>
                    <span className="watch-editor-option">{t(LEAF_COPY[leaf].option)}</span>
                    <span className="watch-editor-hint">{t(LEAF_COPY[leaf].hint)}</span>
                  </Radio>
                ))}
              </RadioGroup>
              {kind === 'TASK' && several && choice.aggregation === 'ALL' && choice.leaf !== 'TASK_FAILED' && (
                <Checkbox
                  checked={!!choice.orAnyFails}
                  onCheckedChange={(checked) => setChoice({ ...choice, orAnyFails: checked })}
                >
                  {t('projects.watchEditorOrAnyFails')}
                </Checkbox>
              )}
            </>
          )}
        </div>

        <div className="watch-editor-field">
          <div className="watch-editor-label">{t('projects.watchEditorThen')}</div>
          <RadioGroup
            className="watch-editor-options"
            value={action}
            onValueChange={(value) => setAction(value)}
          >
            <Radio value="NOTIFY_USER">
              <span className="watch-editor-option">{t('projects.watchEditorNotify')}</span>
            </Radio>
            <Radio value="RESUME_SESSION">
              <span className="watch-editor-option">{t('projects.watchEditorResume')}</span>
              <span className="watch-editor-hint">
                {t('projects.watchEditorResumeHint')}
              </span>
            </Radio>
          </RadioGroup>
          {action === 'RESUME_SESSION' && (
            <SessionPicker
              value={observer}
              onChange={setObserver}
              exclude={targets.filter((target) => target.kind === 'SESSION').map((target) => target.id)}
            />
          )}
        </div>

        <div className="watch-editor-field">
          <div className="watch-editor-label">{t('projects.watchEditorStopAfter')}</div>
          <RadioGroup
            className="watch-editor-ttl"
            variant="button"
            size="small"
            value={ttl}
            onValueChange={(value) => setTtl(value)}
          >
            {TTL_CHOICES.map((c) => (
              <Radio key={c.seconds} value={c.seconds}>
                {t(c.label, { count: c.count })}
              </Radio>
            ))}
          </RadioGroup>
          <span className="watch-editor-hint">
            {t(action === 'RESUME_SESSION'
              ? 'projects.watchEditorExpiresTells'
              : 'projects.watchEditorExpires')}
          </span>
        </div>

        {error && (
          <div className="watch-problem tone-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** The session a RESUME_SESSION watch will wake, found with the ⌘K palette's search. */
function SessionPicker({
  value,
  onChange,
  exclude,
}: {
  value?: string;
  onChange: (id: string | undefined) => void;
  /** The watch's own session targets: a session cannot be resumed by a watch on itself. */
  exclude: readonly string[];
}) {
  const { t } = useLocale();
  const [query, setQuery] = useState('');
  // One search once typing pauses, with the last answer kept up meanwhile, as in the ⌘K palette.
  const searchFor = useSearchText(query);
  const search = useQuery({ ...sessionSearchQuery(searchFor), placeholderData: keepPreviousData });
  const searching = search.isFetching || searchFor !== query;
  const hits = (search.data?.hits ?? []).filter((hit) => !exclude.some((id) => sameResourceId(id, hit.id)));
  return (
    <Combobox
      className="watch-editor-session"
      value={value ?? null}
      placeholder={t('projects.watchEditorPickSession')}
      filter={false}
      onSearch={setQuery}
      loading={searching}
      emptyContent={t(searching ? 'sessions.transcriptFindSearching' : 'projects.watchEditorNoSession')}
      options={hits.map((hit) => ({
        value: hit.id,
        label: hit.agent?.name ? `${hit.title} · ${hit.agent.name}` : hit.title,
      }))}
      onValueChange={(id) => onChange(id ?? undefined)}
    />
  );
}
