import { BranchesOutlined, ExportOutlined, GithubOutlined, LockOutlined, SearchOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { cloneRootFor, type GithubIntegration, type GithubRepository } from '@orbit/shared';
import {
  connectGithub,
  githubBranchesQuery,
  githubErrorText,
  githubRepositoriesQuery,
  repositoryCount,
} from '../lib/githubIntegration';
import {
  githubFolderUsable,
  isValidNewFolder,
  machineName,
  newFolderPath,
  repositoryFolder,
  updatesItself,
  type PickedFolder,
} from '../lib/machineSetup';
import {
  pushedAgo,
  setupChecking,
  setupCloneNeedsUpdate,
  setupCloneUpdating,
  setupGithubAccount,
  setupGithubConnectFailed,
  setupGithubFolderExists,
  setupGithubListFailed,
  setupGithubSignInAgain,
  setupNoAnswer,
} from '../lib/machineSetupCopy';
import { useDirProbe } from '../lib/useDirProbe';
import type { Runner } from './TasksSidePanel';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { useLocale } from '../lib/locale';

/** How many repositories the list shows before anything is typed (board 01, note 4). */
const FIRST_REPOSITORIES = 8;
const TYPED_SETTLE_MS = 300;

/** This tab came back from GitHub's sign-in to this machine's card: From GitHub stays the choice (board 01, note 2). */
const returnKey = (runnerId: string) => `orbit.machineSetup.github.${runnerId}`;

/** Whether this machine's card is the one a GitHub sign-in started from; read once, and forgotten as it is read. */
export function takeGithubReturn(runnerId: string): boolean {
  try {
    const was = sessionStorage.getItem(returnKey(runnerId)) !== null;
    sessionStorage.removeItem(returnKey(runnerId));
    return was;
  } catch {
    return false;
  }
}

function useSettled(value: string, ms = TYPED_SETTLE_MS): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const settle = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(settle);
  }, [value, ms]);
  return settled;
}

/** `orbit-labs/` dimmed, then `orbit-web`. */
function RepositoryName({ fullName }: { fullName: string }) {
  const slash = fullName.indexOf('/');
  return (
    <span className="ghp-name">
      <span className="ghp-owner">{fullName.slice(0, slash + 1)}</span>
      {fullName.slice(slash + 1)}
    </span>
  );
}

const RepoMark = ({ repo }: { repo: Pick<GithubRepository, 'private'> }) => {
  const { t } = useLocale();
  return repo.private ? <LockOutlined aria-label={t('settings.machineSetupGithubPrivate')} /> : <GithubOutlined aria-hidden="true" />;
};

/**
 * The From GitHub option's body (docs/github-workspace-design.md §8, board 01 P1–P3): Connect GitHub until the account
 * is connected, then a search of the repositories Orbit's App reaches, most recently pushed first; once one is picked,
 * its default branch (Other branch for another) and the folder it is cloned into, which the machine is asked about — a
 * folder already there can't be cloned into. Says what it would pick through `onCandidate`; the card's button sends it.
 */
export function GithubFolderOption({
  runner,
  integration,
  queued = false,
  disabled,
  onCandidate,
  onEnter,
}: {
  runner: Runner;
  integration: GithubIntegration;
  queued?: boolean;
  disabled: boolean;
  onCandidate: (folder: PickedFolder | null) => void;
  onEnter: () => void;
}) {
  const { t, resolved } = useLocale();
  const machine = machineName(runner, undefined, t);
  const [params, setParams] = useSearchParams();
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  // The callback's refusal, said once on the card it came back to; the address loses it.
  const [returned] = useState(() => params.get('github_error'));
  useEffect(() => {
    if (params.has('github') || params.has('github_error')) {
      setParams(
        (p) => {
          p.delete('github');
          p.delete('github_error');
          return p;
        },
        { replace: true },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    setConnecting(true);
    setConnectError(null);
    try {
      sessionStorage.setItem(returnKey(runner.id), '1');
    } catch {
      // Without the store the card still comes back; it just opens on its usual choice.
    }
    try {
      await connectGithub(`${window.location.pathname}${window.location.search}`);
    } catch (e) {
      setConnecting(false);
      setConnectError((e as Error).message);
    }
  };

  const root = cloneRootFor({ ...runner, managed: queued || runner.managed, up: runner.online });
  const clones = root !== null;
  const [search, setSearch] = useState('');
  // Floats over the fields below, so it closes on a pick or on leaving the field, which opens it again.
  const [listOpen, setListOpen] = useState(true);
  const q = useSettled(search.trim());
  const [repo, setRepo] = useState<GithubRepository | null>(null);
  const [folder, setFolder] = useState('');
  const [folderOpen, setFolderOpen] = useState(false);
  const [branch, setBranch] = useState('');
  const connected = integration.connected && !integration.needsReconnect;
  const repositories = useQuery({ ...githubRepositoriesQuery(q), enabled: connected && clones });
  const branches = useQuery({ ...githubBranchesQuery(repo?.id ?? 0, ''), enabled: !!repo });

  const name = folder.trim();
  const settledName = useSettled(name, 400);
  // Where the server clones it (@orbit/shared cloneRootFor): home on a clone-workdir/v2 runner.
  const cloneRoot = root ?? '';
  const probe = useDirProbe(runner.id, repo && !queued && !disabled && isValidNewFolder(settledName) ? newFolderPath(cloneRoot, settledName) : undefined, true);
  const found = repo && settledName === name && probe.state === 'answered' ? probe.probe : null;
  const usable = !!repo && githubFolderUsable(found, repo.fullName);
  const folderConflict = !queued && !!found && !found.error && !usable;
  useEffect(() => {
    if (folderConflict) setFolderOpen(true);
  }, [folderConflict, settledName, runner.id]);
  const ref = branch.trim() && branch.trim() !== repo?.defaultBranch ? branch.trim() : null;

  const candidate: PickedFolder | null =
    repo && clones && (queued || usable) && isValidNewFolder(name)
      ? {
          kind: 'github',
          repoId: repo.id,
          repository: repo.fullName,
          private: repo.private,
          defaultBranch: repo.defaultBranch,
          ref,
          name,
          path: newFolderPath(cloneRoot, name),
        }
      : null;
  const candidateKey = candidate ? `${runner.id}:${candidate.path}:${candidate.repoId}:${candidate.name}:${candidate.ref ?? ''}` : '';
  useEffect(() => {
    onCandidate(candidate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey]);

  const pick = (picked: GithubRepository) => {
    setRepo(picked);
    setFolder(repositoryFolder(picked.fullName));
    setFolderOpen(false);
    setBranch('');
    setSearch('');
    setListOpen(false);
  };
  /** Closed without another pick: the one picked stays, or the search while there is none. */
  const closeList = () => {
    if (repo) setSearch('');
    setListOpen(false);
  };
  // The field's keys stay its own (a radio group takes the arrows), and Enter is the button beside it.
  const onFieldKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter' && candidate) onEnter();
  };

  const tooOld = !clones && (
    <span className="msc-verdict warn">{updatesItself(runner) ? setupCloneUpdating(machine, t) : setupCloneNeedsUpdate(machine, t)}</span>
  );

  if (!integration.connected || integration.needsReconnect) {
    return (
      <>
        <strong>{t('projects.machineGithubConnectFirst')}</strong>
        {integration.needsReconnect && <span className="msc-verdict warn">{setupGithubSignInAgain(integration.login ?? '', t)}</span>}
        {returned && <span className="msc-verdict bad">{githubErrorText(returned, t)}</span>}
        {connectError && <span className="msc-verdict bad">{setupGithubConnectFailed(connectError, t)}</span>}
        <span className="ghp-row">
          <Button size="small" icon={<GithubOutlined />} loading={connecting} disabled={disabled} onClick={() => void connect()}>
            {integration.needsReconnect ? t('settings.machineSetupReconnectGithub') : t('settings.machineSetupConnectGithub')}
          </Button>
          <span className="msc-meta">{t('settings.machineSetupConnectGithubMeta')}</span>
        </span>
      </>
    );
  }

  const count = repositoryCount(integration);
  const list = repositories.data?.repositories ?? [];
  const shown = q ? list : list.slice(0, FIRST_REPOSITORIES);
  const picker = (
    <>
      <span className="ghp-acct">
        {setupGithubAccount(integration.login ?? '', count, t)} ·{' '}
        <Link className="msc-change" to="/settings/integrations/github">
          {t('settings.machineSetupChange')}
        </Link>
      </span>
      {tooOld}
      {clones && (
        <>
          <div className="msc-step-title">{t('sessions.ownerRequestWikiRepository')}</div>
          <div
            className="ghp-picker"
            onBlur={(e) => {
              // Another tab in front (Add repositories on GitHub) leaves the field focused, and the list open.
              if (e.currentTarget.contains(document.activeElement)) return;
              if (!e.currentTarget.contains(e.relatedTarget)) closeList();
            }}
          >
            <Input
              className="msc-input ghp-search"
              size="small"
              prefix={<SearchOutlined className="ghp-search-mark" />}
              placeholder={t('settings.machineSetupGithubSearch')}
              aria-label={t('settings.machineSetupGithubSearch')}
              value={repo && !listOpen ? repo.fullName : search}
              role="combobox"
              aria-expanded={listOpen}
              disabled={disabled}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onClick={() => setListOpen(true)}
              onChange={(e) => {
                setSearch(e.target.value);
                setListOpen(true);
              }}
              onKeyDown={(e) => {
                if (!listOpen) {
                  if (e.key === 'ArrowDown') setListOpen(true);
                  onFieldKey(e);
                  return;
                }
                e.stopPropagation();
                if (e.key === 'Enter' && shown[0]) pick(shown[0]);
                if (e.key === 'Escape') closeList();
              }}
            />
            {listOpen && (
              <div
                className="ghp-menu"
                role="listbox"
                aria-label={t('settings.machineSetupGithubSearch')}
                // Pressed with the pointer, the field keeps its focus, so the list is still there for the click.
                onMouseDown={(e) => e.preventDefault()}
              >
                {repositories.isPending ? (
                  <div className="ghp-note">{t('settings.machineSetupGithubLoading')}</div>
                ) : repositories.isError ? (
                  <div className="ghp-note msc-verdict bad">{setupGithubListFailed(repositories.error.message, t)}</div>
                ) : shown.length === 0 ? (
                  <div className="ghp-note">{t('settings.machineSetupGithubNone')}</div>
                ) : (
                  shown.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      role="option"
                      aria-selected={repo?.id === r.id}
                      className="ghp-item"
                      disabled={disabled}
                      onClick={() => pick(r)}
                    >
                      <span className="ghp-mark">
                        <RepoMark repo={r} />
                      </span>
                      <RepositoryName fullName={r.fullName} />
                      <span className="ghp-when">{r.private && <span className="ghp-private">{t('settings.machineSetupGithubPrivate')}</span>}{pushedAgo(r.pushedAt, undefined, t, resolved)}</span>
                    </button>
                  ))
                )}
                {integration.installUrl && (
                  <div className="ghp-foot">
                    {t('settings.machineSetupGithubNotListed')}{' '}
                    <a href={integration.installUrl} target="_blank" rel="noreferrer">
                      {t('settings.machineSetupGithubAddRepositories')} <ExportOutlined />
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
  if (!repo) return picker;

  const branchNames = branches.data?.branches ?? [];
  return (
    <>
      {picker}
      <div className="msc-step-title">{t('projects.machineGithubBranch')}</div>
      <Input
        className="msc-input ghp-branch-input"
        size="small"
        prefix={<BranchesOutlined className="ghp-search-mark" />}
        placeholder={t('settings.providersDefaultTag', { model: repo.defaultBranch })}
        aria-label={t('settings.machineSetupBranch')}
        value={branch}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        list={`ghp-branches-${repo.id}`}
        onChange={(e) => setBranch(e.target.value)}
        onKeyDown={onFieldKey}
      />
      <datalist id={`ghp-branches-${repo.id}`}>
        {branchNames.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>
      <details className="msc-clone-folder" open={folderOpen} onToggle={(e) => setFolderOpen(e.currentTarget.open)}>
        <summary>{t('projects.machineGithubCloneFolder')}</summary>
        <Input
          className="msc-input"
          size="small"
          prefix={<span className="msc-prefix">{newFolderPath(cloneRoot, '')}</span>}
          placeholder={t('settings.machineSetupNewFolderName')}
          aria-label={t('settings.machineSetupNewFolderName')}
          value={folder}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setFolder(e.target.value)}
          onKeyDown={onFieldKey}
          invalid={!!name && !isValidNewFolder(name)}
        />
      </details>
      {!name ? null : !isValidNewFolder(name) ? (
        <span className="msc-verdict bad">{t('settings.machineSetupNewFolderInvalid')}</span>
      ) : queued ? (
        <span className="msc-meta">{t('projects.machineGithubCloudClones')}</span>
      ) : found?.error ? (
        <span className="msc-verdict bad">{found.error}</span>
      ) : folderConflict ? (
        <span className="msc-verdict bad">{setupGithubFolderExists(machine, t)}</span>
      ) : settledName === name && (probe.state === 'unanswered' || probe.state === 'idle') ? (
        <span className="msc-verdict bad">
          {setupNoAnswer(machine, t)}{' '}
          <button className="msc-change" type="button" onClick={probe.again}>
            {t('settings.machineSetupCheckAgain')}
          </button>
        </span>
      ) : !found ? (
        <span className="msc-verdict wait">{setupChecking(machine, t)}</span>
      ) : null}
      <span className="msc-meta">
        {t('settings.machineSetupGithubClonedMeta')}
      </span>
    </>
  );
}
