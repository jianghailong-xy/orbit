import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  WATCH_LIMITS,
  type UpdateWatchRequest,
  type WatchAction,
  type WatchTargetKind,
  type WatchView,
} from '@orbit/shared';
import { sessionSearchQuery, watchesQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { useSearchText } from '../lib/useSearchText';
import { compatibleUuid } from '../lib/uuid';
import {
  DEFAULT_LEAF,
  EDITOR_PREDICATE_VERSION,
  LEAF_COPY,
  TTL_CHOICES,
  choiceOf,
  createWatch,
  createWatchBody,
  describeCondition,
  expiryLabel,
  leavesFor,
  predicateFor,
  sameResourceId,
  updateWatch,
  watchErrorMessage,
  type ConditionChoice,
} from '../lib/watches';
import { WatchTargetLink, useNow } from './WatchParts';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Combobox } from './ui/Combobox';
import { Dialog } from './ui/Dialog';
import { Radio, RadioGroup } from './ui/Radio';

export type WatchEditorMode =
  | { kind: 'create'; targets: readonly { kind: WatchTargetKind; id: string }[] }
  | { kind: 'edit'; watch: WatchView };

/** The deadline choice that leaves an edited watch's expiry where it is. */
const KEEP_DEADLINE = 'keep';

/** How many targets the dialog names before "+N more". */
const SHOWN_TARGETS = 6;

const sameChoice = (a: ConditionChoice | null, b: ConditionChoice | null): boolean =>
  !!a && !!b && a.leaf === b.leaf && a.aggregation === b.aggregation && !!a.orAnyFails === !!b.orAnyFails;

/**
 * Follow (create) or edit a watch. Following asks the three things a watch is — what to wait for, what
 * to do then, and until when — over the targets Follow was pressed on. Editing may change only the
 * condition and the deadline: the server keeps a watch's targets and action as created.
 */
export function WatchEditorModal({ mode, onClose }: { mode: WatchEditorMode; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const now = useNow();
  const editing = mode.kind === 'edit' ? mode.watch : null;
  const targets =
    mode.kind === 'edit'
      ? mode.watch.targets.map((t) => ({ kind: t.targetKind, id: t.targetResourceId }))
      : mode.targets;
  const kinds = [...new Set(targets.map((t) => t.kind))];
  const kind = kinds.length === 1 ? kinds[0] : null;
  const several = targets.length > 1;
  const stored = editing ? choiceOf(editing.predicate) : null;
  // A condition this dialog cannot say — an agent's composite, or one over sessions and tasks at
  // once — is kept exactly as stored, and only its deadline can be changed here.
  const fixedCondition = !kind || (!!editing && !stored);
  const [choice, setChoice] = useState<ConditionChoice | null>(() =>
    editing ? stored : kind ? { leaf: DEFAULT_LEAF[kind], aggregation: 'ALL' } : null,
  );
  const [action, setAction] = useState<WatchAction>('NOTIFY_USER');
  const [observer, setObserver] = useState<string | undefined>();
  const [ttl, setTtl] = useState<number | typeof KEEP_DEADLINE>(
    editing ? KEEP_DEADLINE : WATCH_LIMITS.defaultTtlSeconds,
  );
  const [error, setError] = useState<string | null>(null);
  // One key per dialog: a retried Follow returns the watch the first press made.
  const [idempotencyKey] = useState(compatibleUuid);

  const save = useMutation({
    mutationFn: (): Promise<WatchView> => {
      if (mode.kind === 'create') {
        return createWatch(
          createWatchBody({
            targets,
            choice: choice!,
            action,
            observerSessionId: observer,
            ttlSeconds: ttl === KEEP_DEADLINE ? WATCH_LIMITS.defaultTtlSeconds : ttl,
            idempotencyKey,
          }),
        );
      }
      const body: UpdateWatchRequest = {};
      if (!fixedCondition && choice && !sameChoice(choice, stored)) {
        body.predicateVersion = EDITOR_PREDICATE_VERSION;
        body.predicate = predicateFor(choice);
      }
      if (ttl !== KEEP_DEADLINE) body.ttlSeconds = ttl;
      return updateWatch(mode.watch.id, body);
    },
    onSuccess: (saved) => {
      if (saved?.id) {
        qc.setQueryData<WatchView[]>(watchesQuery().queryKey, (rows) =>
          rows?.some((row) => row.id === saved.id)
            ? rows.map((row) => (row.id === saved.id ? saved : row))
            : rows && [saved, ...rows],
        );
      }
      void qc.invalidateQueries({ queryKey: watchesQuery().queryKey });
      toast.success(
        mode.kind === 'edit'
          ? 'Watch updated'
          : saved?.state === 'MATCHED'
            ? 'Already true, so the watch triggered at once'
            : 'Following',
      );
      onClose();
    },
    onError: (err) => setError(watchErrorMessage(err)),
  });

  const dirty = ttl !== KEEP_DEADLINE || (!fixedCondition && !sameChoice(choice, stored));
  const canSave = editing ? dirty : !!choice && (action === 'NOTIFY_USER' || !!observer);
  const noun = kind === 'SESSION' ? 'session' : kind === 'TASK' ? 'task' : 'target';
  const kept = editing ? expiryLabel(editing, now) : null;

  return (
    <Dialog
      open
      title={editing ? 'Edit watch' : `Follow ${several ? `${targets.length} ${noun}s` : noun}`}
      onClose={onClose}
      className="watch-editor-dialog"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!canSave}
            loading={save.isPending}
            onClick={() => {
              setError(null);
              save.mutate();
            }}
          >
            {editing ? 'Save' : 'Follow'}
          </Button>
        </>
      }
    >
      <div className="watch-editor">
        <div className="watch-editor-field">
          <div className="watch-editor-label">Watching</div>
          <div className="watch-targets">
            {targets.slice(0, SHOWN_TARGETS).map((t) => (
              <WatchTargetLink key={`${t.kind}:${t.id}`} kind={t.kind} id={t.id} />
            ))}
            {targets.length > SHOWN_TARGETS && (
              <span className="watch-muted">+{targets.length - SHOWN_TARGETS} more</span>
            )}
          </div>
        </div>

        <div className="watch-editor-field">
          <div className="watch-editor-label">
            {several ? `Wait until the ${noun}s…` : `Wait until the ${noun}…`}
          </div>
          {fixedCondition || !kind || !choice ? (
            <div className="watch-editor-fixed">
              {editing ? describeCondition(editing.predicate, editing.targets) : 'These targets cannot share one condition.'}
              <span className="watch-editor-hint">
                This condition was set elsewhere and can’t be changed here. Its deadline can.
              </span>
            </div>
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
                  <Radio value="ALL">{`All ${targets.length}`}</Radio>
                  <Radio value="ANY">Any one</Radio>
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
                    <span className="watch-editor-option">{LEAF_COPY[leaf].option}</span>
                    <span className="watch-editor-hint">{LEAF_COPY[leaf].hint}</span>
                  </Radio>
                ))}
              </RadioGroup>
              {kind === 'TASK' && several && choice.aggregation === 'ALL' && choice.leaf !== 'TASK_FAILED' && (
                <Checkbox
                  checked={!!choice.orAnyFails}
                  onCheckedChange={(checked) => setChoice({ ...choice, orAnyFails: checked })}
                >
                  Or as soon as any of them fails
                </Checkbox>
              )}
            </>
          )}
        </div>

        <div className="watch-editor-field">
          <div className="watch-editor-label">Then</div>
          {editing ? (
            <div className="watch-editor-fixed">
              {editing.action === 'NOTIFY_USER' ? 'Notify you' : 'Resume the waiting session'}
              <span className="watch-editor-hint">
                What a watch follows and what it does are fixed when it is created.
              </span>
            </div>
          ) : (
            <>
              <RadioGroup
                className="watch-editor-options"
                value={action}
                onValueChange={(value) => setAction(value)}
              >
                <Radio value="NOTIFY_USER">
                  <span className="watch-editor-option">Notify me</span>
                </Radio>
                <Radio value="RESUME_SESSION">
                  <span className="watch-editor-option">Resume a session</span>
                  <span className="watch-editor-hint">
                    Queues one turn in that session, behind any turn it is running.
                  </span>
                </Radio>
              </RadioGroup>
              {action === 'RESUME_SESSION' && (
                <SessionPicker
                  value={observer}
                  onChange={setObserver}
                  exclude={targets.filter((t) => t.kind === 'SESSION').map((t) => t.id)}
                />
              )}
            </>
          )}
        </div>

        <div className="watch-editor-field">
          <div className="watch-editor-label">{editing ? 'Deadline' : 'Stop watching after'}</div>
          <RadioGroup
            className="watch-editor-ttl"
            variant="button"
            size="small"
            value={ttl}
            onValueChange={(value) => setTtl(value)}
          >
            {editing && <Radio value={KEEP_DEADLINE}>{kept ? `Keep (${kept.text})` : 'Keep'}</Radio>}
            {TTL_CHOICES.map((c) => (
              <Radio key={c.seconds} value={c.seconds}>
                {c.label}
              </Radio>
            ))}
          </RadioGroup>
          <span className="watch-editor-hint">
            {editing && ttl !== KEEP_DEADLINE ? 'Counted from now. ' : ''}
            If the condition has not held by then, the watch expires
            {!editing && action === 'RESUME_SESSION' ? ' and tells the session so' : ''}. Pausing does not
            stop this clock.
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
      placeholder="Pick the session to resume"
      filter={false}
      onSearch={setQuery}
      loading={searching}
      emptyContent={searching ? 'Searching…' : 'No matching session'}
      options={hits.map((hit) => ({
        value: hit.id,
        label: hit.agent?.name ? `${hit.title} · ${hit.agent.name}` : hit.title,
      }))}
      onValueChange={(id) => onChange(id ?? undefined)}
    />
  );
}
