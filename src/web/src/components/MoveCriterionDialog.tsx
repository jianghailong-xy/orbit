import { useState, type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useLocale } from '../lib/locale';
import { moveCriterion } from '../lib/projectDone';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { Radio, RadioGroup } from './ui/Radio';

/** The criterion the done card offers to move, and what the dialog needs to say about the rest. */
export interface MoveCriterionSubject {
  projectId: string;
  projectTitle: string;
  criterionKey: string;
  ordinal: number;
  text: string;
  /** The criterion's open serving tasks, as the done check named them. */
  openTasks: ReadonlyArray<{ taskId: string; title: string }>;
  /** How many criteria the project keeps after the move, and whether all of those are met. */
  keeps: number;
  keepsAllMet: boolean;
}

type Target = 'NEW' | 'EXISTING';

interface ProjectRow { id: string; title: string; status: string; _count?: { tasks?: number } }

/**
 * "Move to a follow-up…" (board 02 ⑥): one dialog, two steps. The first says what moves, what stays
 * and where to; the second says what each project becomes, and its press is the move. The owner's
 * alone (the door refuses a session), and refused while a moving task runs — in the door's words.
 */
export function MoveCriterionDialog({
  subject,
  open,
  onClose,
  onMoved,
}: {
  subject: MoveCriterionSubject;
  open: boolean;
  onClose: () => void;
  onMoved?: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [step, setStep] = useState<'pick' | 'confirm'>('pick');
  const [target, setTarget] = useState<Target>('NEW');
  const [title, setTitle] = useState(t('projects.criteriaMoveFollowUpTitle', { title: subject.projectTitle }));
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const projects = useQuery({
    queryKey: ['projects'],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<ProjectRow[]>('/projects'),
    enabled: open && target === 'EXISTING',
  });
  const candidates = (projects.data ?? [])
    .filter((row) => row.status === 'OPEN' && row.id !== subject.projectId)
    .filter((row) => row.title.toLowerCase().includes(search.trim().toLowerCase()));
  const pickedRow = (projects.data ?? []).find((row) => row.id === picked) ?? null;
  const move = useMutation({
    mutationFn: () => moveCriterion(
      subject.projectId,
      subject.criterionKey,
      target === 'NEW'
        ? {
          newProject: {
            title: title.trim(),
            goal: t('projects.criteriaMoveFollowUpGoal', { title: subject.projectTitle, n: String(subject.ordinal) }),
          },
        }
        : { toProjectId: picked! },
    ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', subject.projectId] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      onMoved?.();
      onClose();
    },
  });
  const ready = target === 'NEW' ? title.trim().length > 0 : picked !== null;
  const destination = target === 'NEW' ? title.trim() : pickedRow?.title ?? '';
  const ordinal = String(subject.ordinal);

  const footer = step === 'pick' ? (
    <>
      <Button onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" disabled={!ready} onClick={() => setStep('confirm')}>{t('projects.criteriaMoveNext')}</Button>
    </>
  ) : (
    <>
      <Button onClick={() => setStep('pick')} disabled={move.isPending}>{t('common.back')}</Button>
      <Button variant="primary" loading={move.isPending} onClick={() => move.mutate()}>
        {t('projects.criteriaMoveConfirmAction', { n: ordinal })}
      </Button>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={move.isPending}
      width={560}
      className="move-criterion-dialog"
      title={step === 'pick'
        ? t('projects.criteriaMoveTitle')
        : t('projects.criteriaMoveConfirmTitle', { n: ordinal, project: destination })}
      footer={footer}
    >
      {step === 'pick' ? (
        <div className="move-criterion-body">
          <div className="move-criterion-label">{t('projects.criteriaMoveMoves')}</div>
          <div className="move-criterion-moves">
            <b>{ordinal} · {subject.text}</b>{' '}
            {subject.openTasks.length > 0 ? (
              <>
                {t('projects.criteriaMoveOpenTasks', { count: subject.openTasks.length })}
                {': '}
                {subject.openTasks.map((task) => task.title).join(', ')}
              </>
            ) : null}
          </div>
          <div className="move-criterion-stays">
            {t('projects.criteriaMoveStays')}{' '}
            {t(subject.keepsAllMet ? 'projects.criteriaMoveKeepsAllMet' : 'projects.criteriaMoveKeeps', { n: String(subject.keeps) })}
          </div>
          <div className="move-criterion-label">{t('projects.criteriaMoveTo')}</div>
          <RadioGroup<Target>
            className="move-criterion-target"
            aria-label={t('projects.criteriaMoveTo')}
            value={target}
            onValueChange={(value) => setTarget(value)}
          >
            <Radio value="NEW">{t('projects.criteriaMoveNewProject')}</Radio>
            <Radio value="EXISTING">{t('projects.criteriaMoveExistingProject')}</Radio>
          </RadioGroup>
          {target === 'NEW' ? (
            <div className="move-criterion-new">
              <Input value={title} aria-label={t('projects.criteriaMoveNewProject')} onChange={(event) => setTitle(event.target.value)} />
              <div className="move-criterion-hint">{t('projects.criteriaMoveNewHint')}</div>
            </div>
          ) : (
            <div className="move-criterion-existing">
              <Input value={search} placeholder={t('projects.criteriaMoveSearch')} aria-label={t('projects.criteriaMoveSearch')} onChange={(event) => setSearch(event.target.value)} />
              <ul className="move-criterion-projects" role="listbox" aria-label={t('projects.criteriaMoveExistingProject')}>
                {candidates.map((row) => (
                  <li
                    key={row.id}
                    role="option"
                    aria-selected={row.id === picked}
                    className={row.id === picked ? 'is-picked' : undefined}
                    onClick={() => setPicked(row.id)}
                  >
                    <span>{row.title}</span>
                    {row._count?.tasks != null ? <span className="move-criterion-meta">{t('projects.criteriaMoveProjectTasks', { n: String(row._count.tasks) })}</span> : null}
                  </li>
                ))}
              </ul>
              <div className="move-criterion-hint">
                {projects.isSuccess && candidates.length === 0 ? t('projects.criteriaMoveNoOpenProjects') : t('projects.criteriaMoveOpenOnly')}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="move-criterion-body">
          <p>
            {subject.keepsAllMet
              ? t('projects.criteriaMoveConfirmThisAllMet', { n: String(subject.keeps) })
              : t('projects.criteriaMoveKeeps', { n: String(subject.keeps) })}
          </p>
          <p>
            {t(target === 'NEW' ? 'projects.criteriaMoveConfirmNew' : 'projects.criteriaMoveConfirmExisting', {
              project: destination,
              n: ordinal,
              count: subject.openTasks.length,
            })}
          </p>
          <p className="move-criterion-hint">{t('projects.criteriaMoveConfirmRecord')}</p>
          {move.error ? <Alert type="error" title={t('projects.criteriaMoveNotMoved')} description={move.error.message} /> : null}
        </div>
      )}
    </Dialog>
  );
}
