import { DesktopOutlined, DownOutlined, GithubOutlined, PlusOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { MANAGED_RUNNER_COPY_KEYS, managedSetupState, newFolderRootFor, type LoginEngine } from '@orbit/shared';
import { githubIntegrationQuery } from '../lib/githubIntegration';
import { useManagesAccount } from '../lib/accounts';
import { encodeId } from '../lib/idCodec';
import type { ManagedRunner } from '../lib/managedRunner';
import { useClaudeHistory } from '../lib/claudeHistoryImport';
import {
  answersDirProbe,
  folderName,
  folderPathPick,
  folderVerdict,
  homeShortPath,
  isFolderPath,
  isConnecting,
  isManagedRunner,
  isValidNewFolder,
  makesNewFolders,
  newFolderPath,
  newFolderPick,
  newFolderVerdict,
  updatesItself,
  type PickedFolder,
} from '../lib/machineSetup';
import {
  setupChecking,
  setupConnectingCreate,
  setupCreateFailed,
  setupFolderOrPathHint,
  setupGithubDonePath,
  setupNeedsUpdate,
  setupNoAnswer,
  setupOfflineCreate,
  setupPathUnchecked,
  setupUpdatingCreate,
} from '../lib/machineSetupCopy';
import type { ClaudeHistoryResult } from '../api';
import type { ProviderChoice } from '../lib/sessionProviderChoices';
import { ClaudeHistoryOffer, type ImportMode } from './ClaudeHistoryOffer';
import { useDirProbe } from '../lib/useDirProbe';
import { GithubFolderOption, takeGithubReturn } from './GithubFolderOption';
import { probeReportsSignedIn } from './RunnerSignIn';
import type { Runner } from './TasksSidePanel';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { Menu } from './ui/Menu';
import { MultiSelect } from './ui/MultiSelect';
import { MachineChoice } from './settings/WorkspaceMachinesPanel';
import { managedFirst, managedRowOf, useMachineName } from '../lib/managedRunner';
import { runnerIsOffline } from '../lib/runnerAttention';
import './MachineSetupCard.css';
import { useLocale } from '../lib/locale';

const TYPED_PATH_SETTLE_MS = 400;

/** The second step's answer for the draft's engine and credential. */
export type SetupCredential =
  | { step: 'signedIn' }
  /** A login that isn't signed in here: RunnerSignIn. */
  | { step: 'signIn' }
  | { step: 'notInstalled' }
  /** A key or a pool: nothing to sign in on this machine. */
  | { step: 'onKey'; label: string; pool: boolean };

export function setupCredentialOf(
  runner: Pick<Runner, 'id' | 'engines'>,
  engine: string,
  provider: Pick<ProviderChoice, 'kind' | 'label'> | null | undefined,
): SetupCredential {
  if (provider && provider.kind !== 'login') {
    return { step: 'onKey', label: provider.label, pool: provider.kind === 'pool' };
  }
  if (probeReportsSignedIn([runner], runner.id, engine as LoginEngine)) return { step: 'signedIn' };
  // Nothing reported is not "nothing installed": a machine that has only just come up says soon.
  if (runner.engines && !runner.engines.find((e) => e.engine === engine)?.installed) return { step: 'notInstalled' };
  return { step: 'signIn' };
}

/** A check the machine gave no answer to, and the way to ask it again. */
function NoAnswer({ machine, onAgain }: { machine: string; onAgain: () => void }) {
  const { t } = useLocale();
  return (
    <span className="msc-verdict bad">
      {setupNoAnswer(machine, t)}{' '}
      <button className="msc-change" type="button" onClick={onAgain}>
        {t('settings.machineSetupCheckAgain')}
      </button>
    </span>
  );
}

/** The Claude Code history an existing folder holds, and how much of it to bring into the new workspace. */
export type HistoryChoice = { history: ClaudeHistoryResult; mode: Exclude<ImportMode, 'none'> };

/** What is typed, once the typing has stopped for a moment: what the machine is asked about. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const settle = setTimeout(() => setSettled(value), TYPED_PATH_SETTLE_MS);
    return () => clearTimeout(settle);
  }, [value]);
  return settled;
}

export function MachineSetupCard({
  runner: initialRunner,
  runners = [initialRunner],
  preferGithub,
  onCancel,
  managed,
  onCreate,
  creating,
  createError,
  welcome,
  headless,
  fullPathHint,
}: {
  runner: Runner;
  runners?: Runner[];
  preferGithub?: boolean;
  onCancel?: () => void;
  /** The account's managed runner, read once for the whole page: how the card treats this runner if it is that one. */
  managed?: ManagedRunner | null;
  /** Make the workspace in this folder, under this name, and bring in the folder's history if one was picked. */
  onCreate: (folder: PickedFolder, name: string, history: HistoryChoice | null, runnerIds: string[]) => void;
  /** The workspace is being made: the fields and the button wait. */
  creating: boolean;
  /** Why the last Create workspace was refused, said on the card until the next try. */
  createError: string | null;
  /** A new account's first machine (docs/mocks/new-user-onboarding): the card greets it. */
  welcome?: boolean;
  /** Settings → New workspace: its page header names the machine, so the card draws no head of its own, and its
   *  folder hint says a full path is taken too (the machine page's card keeps the hint the native cards share). */
  headless?: boolean;
  /** Opened from the Workspaces group's `+` on a machine that already has a workspace: keeps the card's head and
   *  shows the full-path folder hint (matching macOS `MachineSetupCard(addsWorkspace: true)`). */
  fullPathHint?: boolean;
}) {
  const { t } = useLocale();
  // Orbit Cloud for the account's managed runner (machineName).
  const machineLabelId = useId();
  const machineTriggerId = useId();
  const navigate = useNavigate();
  const manages = useManagesAccount();
  const runOnId = useId();
  const machineNameOf = useMachineName();
  const github = useQuery(githubIntegrationQuery());
  const offersGithub = github.data?.available === true;
  const [params] = useSearchParams();
  const [githubOpen, setGithubOpen] = useState<boolean | null>(() => {
    const returned = takeGithubReturn(initialRunner.id) || params.has('github') || params.has('github_error');
    return returned ? true : null;
  });
  const fromGithub = offersGithub && (githubOpen ?? (preferGithub || !!welcome));
  const [localId, setLocalId] = useState(initialRunner.id);
  const [selectedIds, setSelectedIds] = useState([initialRunner.id]);
  const activeIds = runners.length === 1 ? [runners[0].id] : selectedIds.filter(id => runners.some(r => r.id === id));
  const runner = runners.find(r => r.id === (fromGithub ? activeIds[0] : localId)) ?? initialRunner;
  const machine = machineNameOf(runner);
  const machineStatus = (r: Runner) =>
    managedRowOf(managed ?? null, r.id, t)?.label ?? (runnerIsOffline(r, Date.now()) ? t('settings.runnerOffline') : t('settings.runnerOnline'));
  const cloudId = runners.find(r => isManagedRunner(r, managed?.status.runnerId))?.id ?? null;
  const managedState = managedSetupState(runner.id, managed?.status);
  const offline = !managedState && runner.online !== true;
  const [existingFolder, setExistingFolder] = useState(false);
  const probes = answersDirProbe(runner);
  // A managed runner that isn't up makes the folder when its first session is claimed, on any runner version.
  const usable = !!managedState || (probes && (existingFolder || makesNewFolders(runner)));
  const disabled = offline || !usable;
  // Where the server will make it (@orbit/shared newFolderRootFor). Only a usable card shows or sends a root, and a
  // managed runner always has one, so '' is never drawn.
  const root =
    newFolderRootFor({
      managed: !!runner.managed || !!managedState,
      up: runner.online === true,
      reposRoot: runner.reposRoot,
      capabilities: runner.capabilities,
    }) ?? '';

  const [typed, setTyped] = useState('');
  const folder = typed.trim();
  const settled = useSettled(folder);
  // A full path is asked about as typed; a name, where it would go: a folder, or a file, may be there already.
  const fullPath = existingFolder || isFolderPath(folder);
  const asked = isFolderPath(settled)
    ? settled
    : !existingFolder && isValidNewFolder(settled) ? newFolderPath(root, settled) : undefined;
  const probe = useDirProbe(runner.id, !fromGithub && !managedState && !disabled ? asked : undefined, true);
  const found = settled === folder && probe.state === 'answered' ? probe.probe : null;
  const verdict = found ? (fullPath ? folderVerdict(found, machine, t) : newFolderVerdict(found, machine, t)) : null;
  // A managed runner that isn't up makes a named folder unchecked, but a full path is only taken once it's checked.
  const typedPick: PickedFolder | null = managedState
    ? !fullPath && isValidNewFolder(folder) ? { kind: 'new', name: folder, path: newFolderPath(root, folder) } : null
    : !found
      ? null
      : fullPath
        ? folderPathPick(found, machine, t)
        : isValidNewFolder(folder)
          ? newFolderPick(found, folder, root, machine, t)
          : null;

  const [repository, setRepository] = useState<PickedFolder | null>(null);
  const showDetails = !fromGithub || (github.data?.connected && !github.data.needsReconnect);
  const candidate = fromGithub ? repository : typedPick;
  // Not the folder field's lock: a machine too old to make folders may clone, and the picker says when it can't.
  const locked = fromGithub ? offline : disabled;

  // The workspace's name: the folder's until it is edited, and from then on what was typed, empty included.
  const [editedName, setEditedName] = useState<string | null>(null);
  const followed = fromGithub ? (repository?.kind === 'github' ? repository.name : '') : fullPath ? folderName(folder) : folder;
  const shownName = editedName ?? followed;
  const name = shownName.trim();
  const nameMissing = editedName !== null && !name;

  // A folder already there may hold Claude Code history: offered under the name, imported once the workspace is made.
  const existingPath = candidate?.kind === 'existing' ? candidate.path : '';
  const history = useClaudeHistory(runner.id, existingPath, !!existingPath);
  const [importMode, setImportMode] = useState<ImportMode>('none');
  useEffect(() => setImportMode('none'), [history]);

  const canCreate = showDetails && (!fromGithub || activeIds.length > 0) && !!candidate && !!name && !locked && !creating;
  const create = () => {
    if (!canCreate || !candidate) return;
    const importChoice = history && importMode !== 'none' ? { history, mode: importMode } : null;
    onCreate(candidate, name, importChoice, fromGithub ? activeIds : [runner.id]);
  };
  const onFieldKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') create();
  };

  return (
    <div className="msc">
      {!headless && (
        <div className="msc-head">
          <div>
            {welcome && <div className="msc-meta">{t('sessions.welcomeTitle')}</div>}
            <div className="msc-title">{t('settings.machineSetupCreate')}</div>
            <div className="msc-sub">{t('projects.machineSetupChooseStart')}</div>
          </div>
        </div>
      )}
      <div className="msc-body">
        {offersGithub && (
          <div className="msc-choices" role="group" aria-label={t('projects.machineSetupSource')}>
            <button type="button" aria-pressed={fromGithub} disabled={creating} onClick={() => setGithubOpen(true)}>
              <GithubOutlined /> {t('settings.machineSetupFromGithub')}
            </button>
            <button type="button" aria-pressed={!fromGithub} disabled={creating} onClick={() => { setGithubOpen(false); setRepository(null); }}>
              <DesktopOutlined /> {t('projects.machineSetupFromMachine')}
            </button>
          </div>
        )}
        <div className="msc-sub">{fromGithub ? t('projects.machineSetupGithubSub') : t('projects.machineSetupLocalSub')}</div>
        {!fromGithub && (
          <div className="msc-machine">
            <div id={machineLabelId} className="msc-step-title">{t('settings.secretsColMachine')}</div>
            <Menu
              disabled={creating}
              popupClassName="msc-machine-menu"
              trigger={
                <button id={machineTriggerId} type="button" className="msc-machine-trigger" aria-labelledby={`${machineLabelId} ${machineTriggerId}`}>
                  <span className="msc-machine-name">{machine} · {machineStatus(runner)}</span>
                  <DownOutlined aria-hidden />
                </button>
              }
              items={[
                {
                  type: 'group',
                  key: 'machines',
                  label: t('settings.secretsColMachine'),
                  children: runners.map(r => ({
                    key: r.id,
                    textValue: machineNameOf(r),
                    label: (
                      <span className="msc-machine-row">
                        <span className="msc-machine-name">{machineNameOf(r)}</span>
                        <span className="msc-meta">{machineStatus(r)}</span>
                      </span>
                    ),
                    checked: r.id === runner.id,
                    closeOnSelect: true,
                    onSelect: () => {
                      // Picking the machine already chosen keeps what is typed.
                      if (r.id === runner.id) return;
                      setLocalId(r.id);
                      setTyped('');
                      setEditedName(null);
                    },
                  })),
                },
                ...(manages
                  ? [
                      { type: 'separator' as const, key: 'connect-separator' },
                      { key: 'connect', icon: <PlusOutlined />, label: `${t('projects.machineSetupConnect')}…`, onSelect: () => navigate('/runners/register') },
                    ]
                  : []),
              ]}
            />
          </div>
        )}
      </div>

      {managedState ? (
        <div className="msc-notice">{fromGithub && managedState === 'preparing' ? (
          <><strong>{t('projects.machineSetupCloudReady')}</strong><br />{t('projects.machineSetupCloudReadySub')}</>
        ) : t(MANAGED_RUNNER_COPY_KEYS.setup.notice[managedState])}</div>
      ) : offline ? (
        // Never heard from is a machine still coming up, not one gone away; and with nothing declared yet, not
        // one too old to check folders either.
        <div className="msc-notice">{isConnecting(runner) ? setupConnectingCreate(machine, t) : setupOfflineCreate(machine, t)}</div>
      ) : (
        !fromGithub && !usable && (
          <div className="msc-notice">
            {updatesItself(runner) ? (
              setupUpdatingCreate(machine, t)
            ) : (
              <>
                {setupNeedsUpdate(machine, t)} <Link to={`/settings/machines/${encodeId(runner.id)}`}>{t('settings.machineSetupOpenMachine')}</Link>
              </>
            )}
          </div>
        )
      )}

      <div className="msc-body">
        {fromGithub && github.data ? (
          <div className="msc-field msc-github" data-field="folder">
            <GithubFolderOption
              runner={runner}
              integration={github.data}
              queued={!!managedState && !runner.online}
              disabled={creating || (offline && !!github.data.connected && !github.data.needsReconnect)}
              onCandidate={setRepository}
              onEnter={create}
            />
            <div className="msc-line">
              {createError ? (
                <span className="msc-verdict bad">{setupCreateFailed(createError, t)}</span>
              ) : (
                repository?.kind === 'github' && (
                  <span className="msc-done-line">
                    <span className="msc-path">{setupGithubDonePath(repository.repository, homeShortPath(repository.path), t)}</span>
                    <span className="msc-meta">{t('settings.machineSetupGithubDone')}</span>
                  </span>
                )
              )}
            </div>
          </div>
        ) : (
          <div className="msc-field" data-field="folder">
            <div className="msc-choices" role="group" aria-label={t('projects.machineSetupFolderType')}>
              {[true, false].map((existing) => (
                <button key={String(existing)} type="button" aria-pressed={fullPath === existing} disabled={creating} onClick={() => {
                  setExistingFolder(existing);
                  setTyped('');
                }}>{existing ? t('projects.machineSetupExistingFolder') : t('sessions.folderDialogNew')}</button>
              ))}
            </div>
            <div className="msc-step-title">{fullPath ? t('settings.machineSetupFolder') : t('sessions.folderDialogName')}</div>
            <Input
              className="msc-input"
              size="small"
              prefix={fullPath ? undefined : <span className="msc-prefix">{newFolderPath(root, '')}</span>}
              placeholder={existingFolder ? '/path/to/folder' : t('settings.machineSetupNewFolderName')}
              aria-label={t('settings.machineSetupFolder')}
              value={typed}
              disabled={disabled || creating}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={onFieldKey}
              invalid={!!folder && !fullPath && !isValidNewFolder(folder)}
            />
            <div className="msc-line">
              {createError ? (
                <span className="msc-verdict bad">{setupCreateFailed(createError, t)}</span>
              ) : !folder ? (
                <span className="msc-meta">{existingFolder ? t('projects.machineSetupFullPath') : headless || fullPathHint ? setupFolderOrPathHint(root.replace(/[/\\]+$/, ''), t) : t('settings.machineSetupFolderHint')}</span>
              ) : existingFolder && !isFolderPath(folder) ? (
                <span className="msc-verdict bad">{t('projects.machineSetupFullPath')}</span>
              ) : !fullPath && !isValidNewFolder(folder) ? (
                <span className="msc-verdict bad">{t('settings.machineSetupNewFolderInvalid')}</span>
              ) : managedState && fullPath ? (
                <span className="msc-meta">{setupPathUnchecked(machine, t)}</span>
              ) : managedState ? (
                <span className="msc-meta">{t(MANAGED_RUNNER_COPY_KEYS.setup.folderUnchecked[managedState])}</span>
              ) : verdict ? (
                // Nothing there yet reads as a note; anything there, a check that failed, or a full path, says what it is.
                fullPath || found?.exists || found?.error ? (
                  <span className={`msc-verdict ${verdict.tone}`}>{verdict.text}</span>
                ) : (
                  <span className="msc-meta">{t('settings.machineSetupNewFolderWithWorkspace')}</span>
                )
              ) : settled === folder && (probe.state === 'unanswered' || probe.state === 'idle') ? (
                <NoAnswer machine={machine} onAgain={probe.again} />
              ) : (
                <span className="msc-verdict wait">{setupChecking(machine, t)}</span>
              )}
            </div>
          </div>
        )}

        {showDetails && (
          <>
            <div className="msc-field" data-field="name">
              <div className="msc-step-title">{t('settings.machineSetupCreatedRenameLabel')}</div>
              <div className="msc-row">
                <Input
                  className="msc-input"
                  size="small"
                  placeholder={followed || t('settings.machineSetupNamePlaceholder')}
                  aria-label={t('settings.machineSetupName')}
                  value={shownName}
                  disabled={locked || creating}
                  onChange={(e) => setEditedName(e.target.value)}
                  onKeyDown={onFieldKey}
                  invalid={nameMissing}
                />
              </div>
              <div className="msc-line">
                {nameMissing ? (
                  <span className="msc-verdict bad">{t('settings.machineSetupNameEmpty')}</span>
                ) : (
                  <span className="msc-meta">{editedName !== null ? t('settings.machineSetupNameEdited') : t('settings.machineSetupNameHint')}</span>
                )}
              </div>
            </div>

            {fromGithub && runners.length > 1 && (
              <div className="msc-field" data-field="run-on">
                <label className="msc-step-title" htmlFor={runOnId}>{t('projects.machineSetupRunOn')}</label>
                <MultiSelect
                  id={runOnId}
                  className="msc-run-on"
                  popupClassName="msc-run-on-list"
                  placeholder={t('projects.machineSetupChooseMachine')}
                  value={activeIds}
                  disabled={creating}
                  onValueChange={setSelectedIds}
                  options={managedFirst(runners, cloudId).map(r => ({ value: r.id, label: machineNameOf(r) }))}
                  renderOption={option => <MachineChoice open runner={runners.find(r => r.id === option.value)} />}
                />
                <div className="msc-line msc-meta">{t('projects.machineSetupAddMore')}</div>
              </div>
            )}
            {history && !fromGithub && (
              <div className="msc-field" data-field="history">
                <ClaudeHistoryOffer history={history} value={importMode} onChange={setImportMode} />
              </div>
            )}
            <div className="msc-actions">
              {onCancel && <Button disabled={creating} onClick={onCancel}>{t('common.cancel')}</Button>}
              <Button variant="primary" disabled={!canCreate} loading={creating} onClick={create}>
                {t('settings.machineSetupCreate')}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Brought into view as it appears: what lands under the card can land below the fold, and this pane
 *  has no tail to follow. Clear of the pane's fade (`.msc-revealed`), and again as a picture in it loads,
 *  which pushes its end back down. */
export function RevealedOnArrival({ className, children }: { className?: string; children: ReactNode }) {
  const arrived = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = arrived.current;
    if (!element) return;
    // Not an expression body: a browser may answer with a promise, which React would take for a cleanup.
    const reveal = () => {
      element.scrollIntoView({ block: 'nearest' });
    };
    reveal();
    // An image's `load` doesn't bubble, but it is seen on its way down to the image.
    element.addEventListener('load', reveal, true);
    return () => element.removeEventListener('load', reveal, true);
  }, []);
  return (
    <div ref={arrived} className={className ? `msc-revealed ${className}` : 'msc-revealed'}>
      {children}
    </div>
  );
}
