import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MANAGED_RUNNER_COPY_KEYS, type RunnerEngineHealth } from '@orbit/shared';
import { api, ApiError, approveDeviceEnrollment, denyDeviceEnrollment, getDeviceEnrollment, type DeviceEnrollment } from '../api';
import { copyText } from '../lib/clipboard';
import { encodeId } from '../lib/idCodec';
import { machineDraftPath } from '../lib/machineSetup';
import { useManagedRunner } from '../lib/managedRunner';
import { seatsTaken } from '../lib/teamMachines';
import { runnerInstallCommandWindows } from '../lib/runnerCopy';
import { ENGINE_CLI_NAME } from '../lib/runnerEngines';
import {
  agentSetupPrompt,
  approvedWaiting,
  CODE_PLACEHOLDER,
  codeNameConflict,
  NOT_ONLINE_AFTER_MS,
  notOnlineTitle,
  stepOnline,
  troubleOnlinePrompt,
  troubleSetupPrompt,
} from '../lib/addRunnerCopy';
import { EnrollmentDetails } from '../pages/EnrollPage';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import {
  welcomeAgentPrompt,
} from '../lib/welcomeCopy';
import { WelcomeHead } from './WelcomeCard';
import { Segmented } from './ui/Segmented';
import { type createTranslator } from '@orbit/shared';
import { useLocale } from '../lib/locale';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

type OS = 'macOS' | 'Linux' | 'Windows';
const OS_OPTIONS = (['Linux', 'macOS', 'Windows'] as const).map((value) => ({ value, label: value }));

// The commands name the origin this page was opened at, which serves install.sh, the runner
// binaries (/dl) and the API. The binary's defaultServer and install.sh's BASE_URL are baked to
// the deployment's PUBLIC_ORIGIN at build time (see src/web/Dockerfile + build-binaries.sh), so
// the commands need no --server / ORBIT_BASE_URL override wherever this is deployed.
// runner-setup.md, the agent's runbook, is served beside install.sh and rewritten the same way.

// One command per OS: the install script ends by exec'ing `orbit register`, so there is no
// separate register step to copy.
function buildInstallCommands(origin: string): Record<OS, string> {
  return {
    macOS: `curl -fsSL ${origin}/install.sh | bash`,
    Linux: `curl -fsSL ${origin}/install.sh | bash`,
    Windows: runnerInstallCommandWindows(origin),
  };
}

/** The engines the page names: what a runner runs, per its lead sentence. */
const CHECKED_ENGINES = ['claude', 'codex', 'kimi'] as const;

interface Runner {
  id: string;
  name: string;
  online?: boolean;
  engines?: RunnerEngineHealth[];
}

function CommandBox({ cmd, copied, onCopy }: { cmd: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="runner-cmd">
      <code className="runner-cmd-text">
        <span className="runner-cmd-prompt">$</span>
        {cmd}
      </code>
      <CopyButton copied={copied} onCopy={onCopy} />
    </div>
  );
}

function CopyButton({ copied, onCopy, label, primary = false }: { copied: boolean; onCopy: () => void; label?: string; primary?: boolean }) {
  const { t } = useLocale();
  return (
    <button className={`runner-copy ${primary ? 'primary' : ''} ${copied ? 'copied' : ''}`} onClick={onCopy} type="button">
      {copied ? <CheckOutlined /> : <CopyOutlined />}
      {copied ? t('settings.accountCopyCopied') : (label ?? t('settings.runnerCopy'))}
    </button>
  );
}

/** A sentence to paste into an agent, with its own Copy. */
function PromptBox({ text, copied, onCopy, label, primary }: { text: string; copied: boolean; onCopy: () => void; label?: string; primary?: boolean }) {
  return (
    <div className="runner-prompt">
      <div className="runner-prompt-text">{text}</div>
      <CopyButton copied={copied} onCopy={onCopy} label={label} primary={primary} />
    </div>
  );
}

type StepState = 'waiting' | 'current' | 'done' | 'warn' | 'later';

function Step({ n, state, title, aside, children }: { n: number; state: StepState; title: ReactNode; aside?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`runner-step ${state}`} data-step={n}>
      <span className="runner-step-dot" aria-hidden>
        {state === 'done' ? <CheckOutlined /> : state === 'warn' ? '!' : state === 'waiting' ? null : n}
      </span>
      <div className="runner-step-body">
        <div className="runner-step-title">{title}</div>
        {children}
      </div>
      {aside && <span className="runner-step-aside">{aside}</span>}
    </div>
  );
}

function engineStatus(engines: RunnerEngineHealth[], engine: (typeof CHECKED_ENGINES)[number], t: TranslateFn): { label: string; ok: boolean } {
  const health = engines.find((e) => e.engine === engine);
  if (!health?.installed) return { label: t('projects.machineEngineMissing'), ok: false };
  if (health.auth === 'yes') return { label: t('settings.runnerEngineSignedIn'), ok: true };
  if (health.auth === 'no') return { label: t('settings.runnerEngineSignedOut'), ok: false };
  return { label: t('settings.deepseekUnknown'), ok: false };
}

/** The code `orbit register` printed, from the code itself or the /enroll link around it. */
function codeOf(raw: string): string {
  const text = raw.trim();
  const inLink = /[?&]code=([^&\s#]+)/.exec(text);
  return (inLink ? decodeURIComponent(inLink[1]) : text).toUpperCase();
}

/** Right-pane guide for connecting a new runner machine (shown from the side panel's “Add”). */
export function RunnerRegisterGuide({ inSettings = false }: { inSettings?: boolean } = {}) {
  const { t } = useLocale();
  // Settings' Add a machine points at the managed runner's Set up page while the server offers one.
  const { managed } = useManagedRunner(inSettings);
  const navigate = useNavigate();
  const [os, setOs] = useState<OS>('Linux');
  // Which Copy shows “Copied”: the command, the agent's prompt, or a trouble prompt.
  const [copied, setCopied] = useState<string | null>(null);
  // The "Copied" reset is cancelled when this goes, so it never updates a component that is gone.
  const copiedReset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedReset.current), []);
  const origin = window.location.origin;
  const installCmd = buildInstallCommands(origin);

  const copy = (key: string, text: string) => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(key);
      // Revert the “✓ Copied” affordance after a beat.
      clearTimeout(copiedReset.current);
      copiedReset.current = setTimeout(() => setCopied(null), 1600);
    });
  };

  // Reuse the sidebar's runner-online signal (same ['runners'] query + cache); poll a
  // little faster while the user is actively waiting for the handshake to complete.
  const runners = useQuery({
    queryKey: ['runners'],
    queryFn: () => api<Runner[]>('/runners'),
    refetchInterval: 5000,
  });
  const list = runners.data;

  // A machine approved here, through its code (the fallback for a machine with no browser): the page then
  // waits for that runner, by id. Approved in the browser tab instead, it is found the way it always was.
  const [approved, setApproved] = useState<{ id: string; name: string; at: number } | null>(null);

  // There is no realtime "runner came online" push, so detect the handshake by polling
  // the runner list (the same signal that drives the sidebar's online dot) and watching
  // for a runner that wasn't already online when this page opened.
  // TODO: switch to a push signal if the API ever exposes one.
  const baselineOnline = useRef<Set<string> | null>(null);
  const [connected, setConnected] = useState<{ id: string; name: string } | null>(null);
  // An account with no machine at all is a new one: the guide is the first step of its welcome card
  // (docs/mocks/new-user-onboarding, P3), and moves on to the machine's setup card by itself.
  const [welcome, setWelcome] = useState(false);
  useEffect(() => {
    if (!list) return;
    if (baselineOnline.current === null) {
      // First load establishes the baseline; nothing to detect yet.
      baselineOnline.current = new Set(list.filter((r) => r.online).map((r) => r.id));
      setWelcome(!inSettings && list.length === 0);
      return;
    }
    if (connected) return; // latch the first runner we see come online
    const fresh = approved
      ? list.find((r) => r.id === approved.id && r.online)
      : list.find((r) => r.online && !baselineOnline.current!.has(r.id));
    if (fresh) setConnected({ id: fresh.id, name: fresh.name });
  }, [list, connected, inSettings, approved]);

  useEffect(() => {
    if (welcome && connected) navigate(machineDraftPath(connected.id), { replace: true });
  }, [welcome, connected, navigate]);

  // The code fallback: closed until asked for, then a box, then the request it found.
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [request, setRequest] = useState<DeviceEnrollment | null>(null);
  // What the fallback last said: a code that found nothing, a failed decision (error), or a denial (not).
  const [codeNote, setCodeNote] = useState<{ text: string; error: boolean } | null>(null);
  const [codeBusy, setCodeBusy] = useState<'check' | 'approve' | 'deny' | null>(null);
  const [troubleOpen, setTroubleOpen] = useState(false);

  // A clock for the request's countdown and for an approved machine that is slow to come online.
  const [now, setNow] = useState(() => Date.now());
  const ticking = (!!request && !approved) || (!!approved && !connected);
  useEffect(() => {
    if (!ticking) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);

  const checkCode = async () => {
    const code = codeOf(codeInput);
    if (!code) return;
    setCodeBusy('check');
    setCodeNote(null);
    try {
      const found = await getDeviceEnrollment(code);
      if (found.status === 'APPROVED' && found.runnerId) {
        setApproved({ id: found.runnerId, name: found.name, at: Date.now() });
      } else if (found.status === 'PENDING') {
        setRequest(found);
      } else {
        setCodeNote({ text: t('projects.machineCodeNotFound'), error: true });
      }
    } catch {
      setCodeNote({ text: t('projects.machineCodeNotFound'), error: true });
    } finally {
      setCodeBusy(null);
    }
  };

  const decide = async (approve: boolean) => {
    if (!request) return;
    setCodeBusy(approve ? 'approve' : 'deny');
    setCodeNote(null);
    try {
      if (approve) {
        const done = await approveDeviceEnrollment(request.userCode);
        if (done.runnerId) setApproved({ id: done.runnerId, name: done.name, at: Date.now() });
      } else {
        await denyDeviceEnrollment(request.userCode);
        setCodeNote({ text: t('projects.machineCodeDenied'), error: false });
        setCodeInput('');
      }
      setRequest(null);
    } catch (e) {
      // Expired, or used up, while the page sat open.
      setRequest(null);
      setCodeNote({ text: e instanceof ApiError && e.status === 404 ? t('projects.machineCodeNotFound') : (e as Error).message, error: true });
    } finally {
      setCodeBusy(null);
    }
  };

  // Once a machine is in view — a request found by its code, one approved here, or one online — the two ways
  // in fold away and the page is about that machine.
  const focused = !!request || !!approved || !!connected;
  const isApproved = !!approved || !!connected;
  const slowToConnect = !!approved && !connected && now - approved.at >= NOT_ONLINE_AFTER_MS;
  const engines = connected ? list?.find((r) => r.id === connected.id)?.engines : undefined;
  const expiresIn = request ? Date.parse(request.expiresAt) - now : null;

  // The code fallback and the trouble prompts, the same on the welcome card's first step and on the page.
  const codeForm = (
    <form
      className="runner-code-row"
      onSubmit={(e) => {
        e.preventDefault();
        void checkCode();
      }}
    >
      <Input
        className="runner-code-input"
        aria-label={t('auth.enrollVerificationCode')}
        placeholder={CODE_PLACEHOLDER}
        value={codeInput}
        autoFocus
        onChange={(e) => setCodeInput(e.target.value)}
      />
      <Button type="submit" disabled={!codeOf(codeInput)} loading={codeBusy === 'check'}>
        {t('projects.machineCheckCode')}
      </Button>
    </form>
  );
  const requestCard = request && (
    <div className="runner-request">
      <div className="runner-step-sub">{t('projects.machineCodeRequestLead')}</div>
      <EnrollmentDetails info={request} expiresIn={expiresIn} />
      {request.nameConflict && <div className="runner-request-conflict">{codeNameConflict(request.name, t)}</div>}
      <div className="runner-request-actions">
        <Button
          variant="primary"
          danger={request.nameConflict}
          disabled={codeBusy !== null}
          loading={codeBusy === 'approve'}
          onClick={() => void decide(true)}
        >
          {request.nameConflict ? t('settings.runnerReregister') : t('projects.machineCodeApprove')}
        </Button>
        <Button disabled={codeBusy !== null} loading={codeBusy === 'deny'} onClick={() => void decide(false)}>
          {t('settings.runnerDeny')}
        </Button>
        <span className="runner-request-warning">{t('projects.machineCodeWarning')}</span>
      </div>
    </div>
  );
  const codeNoteLine = codeNote && (
    <div className={`runner-code-note${codeNote.error ? ' error' : ''}`} role={codeNote.error ? 'alert' : undefined}>
      {codeNote.text}
    </div>
  );
  const setupTrouble = (
    <div className="runner-trouble">
      <div className="runner-step-sub">{t('projects.machineTroubleHelp')}</div>
      <PromptBox text={troubleSetupPrompt(origin)} copied={copied === 'trouble'} onCopy={() => copy('trouble', troubleSetupPrompt(origin))} />
    </div>
  );
  const onlineTrouble = (
    <div className="runner-trouble warn">
      <div className="runner-step-sub">{t('projects.machineNotOnlineHelp')}</div>
      <PromptBox text={troubleOnlinePrompt(origin)} copied={copied === 'online'} onCopy={() => copy('online', troubleOnlinePrompt(origin))} />
    </div>
  );

  if (welcome) {
    return (
      <div className="runner-guide">
        <div className="msc-draft">
          <div className="msc welcome-card">
            <WelcomeHead />
            <div className="msc-step" data-step="computer">
              <span className="msc-num">1</span>
              <div>
                <div className="msc-step-title">{t('sessions.welcomeComputer')}</div>
                <div className="msc-step-help">{t('sessions.welcomeComputerOwn')}</div>
                {!focused && (
                  <>
                    <div className="welcome-prompt">
                      <PromptBox
                        text={welcomeAgentPrompt(origin)}
                        copied={copied === 'prompt'}
                        onCopy={() => copy('prompt', welcomeAgentPrompt(origin))}
                        label={t('sessions.welcomeCopyPrompt')}
                        primary
                      />
                    </div>
                    <div className="msc-step-help welcome-run-yourself">{t('sessions.welcomeRunYourself')}</div>
                    <Segmented<OS>
                      className="runner-os"
                      aria-label={t('projects.runnerOperatingSystem')}
                      value={os}
                      onValueChange={setOs}
                      options={OS_OPTIONS}
                    />
                    {os === 'Windows' && <div className="msc-step-help">{t('settings.runnerWindowsNote')}</div>}
                    <div className="welcome-cmd">
                      <CommandBox cmd={installCmd[os]} copied={copied === 'cmd'} onCopy={() => copy('cmd', installCmd[os])} />
                    </div>
                  </>
                )}
                {requestCard}
                {!request &&
                  (slowToConnect ? (
                    onlineTrouble
                  ) : (
                    <div className="msc-verdict wait">{approved ? approvedWaiting(approved.name, t) : t('sessions.welcomeWaitingConnect')}</div>
                  ))}
                {!focused && codeOpen && codeForm}
                {!isApproved && codeNoteLine}
                {!focused && (
                  <div className="msc-alt welcome-links">
                    {!codeOpen && (
                      <button type="button" className="msc-change" onClick={() => setCodeOpen(true)}>
                        {t('sessions.welcomeNoBrowser')}
                      </button>
                    )}
                    {!troubleOpen && (
                      <button type="button" className="msc-change" onClick={() => setTroubleOpen(true)}>
                        {t('sessions.welcomeHavingTrouble')}
                      </button>
                    )}
                  </div>
                )}
                {!focused && troubleOpen && setupTrouble}
              </div>
            </div>
            <div className="msc-step" data-step="model">
              <span className="msc-num">2</span>
              <div>
                <div className="msc-step-title">{t('sessions.welcomeModel')}</div>
                <div className="msc-step-help">{t('sessions.welcomeModelHelp')}</div>
                <div className="welcome-later">{t('sessions.welcomeAfterStepOne')}</div>
              </div>
            </div>
            <div className="msc-step" data-step="first">
              <span className="msc-num">3</span>
              <div>
                <div className="msc-step-title">{t('sessions.welcomeFirst')}</div>
                <div className="welcome-later">{t('sessions.welcomeAfterStepOne')}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={inSettings ? undefined : 'runner-guide'}>
      <div className={inSettings ? undefined : 'runner-center'}>
        <h1 className="page-title" style={inSettings ? { marginTop: 8 } : undefined}>{t('settings.runnerAdd')}</h1>
        <p className="runner-sub">{t('projects.machineAddLead')}</p>
        {inSettings && managed?.display.ensure && (
          <p className="runner-sub runner-managed-entry">
            <Link to="/settings/machines/managed">{t(MANAGED_RUNNER_COPY_KEYS.entry.register)}</Link>
          </p>
        )}
        {inSettings && seatsTaken(managed?.status) && <p className="runner-sub runner-managed-entry">{seatsTaken(managed?.status)}</p>}

        {!focused && (
          <>
            <section className="runner-way runner-way-agent">
              <div className="runner-way-title">
                <span className="runner-way-spark" aria-hidden>✦</span>
                {t('settings.runnerAskAgent')}
              </div>
              <div className="runner-way-help">{t('settings.runnerAskAgentHelp')}</div>
              <PromptBox
                text={agentSetupPrompt(origin)}
                copied={copied === 'prompt'}
                onCopy={() => copy('prompt', agentSetupPrompt(origin))}
                label={t('sessions.welcomeCopyPrompt')}
                primary
              />
            </section>

            <div className="runner-ways-or" role="separator" aria-label={t('settings.machineSetupOr')}>
              <span>{t('settings.machineSetupOr')}</span>
            </div>

            <section className="runner-way runner-way-command">
              <div className="runner-way-title">{t('projects.machineRunYourself')}</div>
              <div className="runner-way-help">{t('projects.machineRunYourselfHelp')}</div>
              <Segmented<OS>
                className="runner-os"
                aria-label={t('projects.runnerOperatingSystem')}
                value={os}
                onValueChange={setOs}
                options={OS_OPTIONS}
              />
              {os === 'Windows' && <div className="runner-way-help">{t('settings.runnerWindowsNote')}</div>}
              <CommandBox cmd={installCmd[os]} copied={copied === 'cmd'} onCopy={() => copy('cmd', installCmd[os])} />
            </section>
          </>
        )}

        <div className="runner-steps">
          <Step n={1} state={isApproved || request ? 'done' : 'waiting'} title={t('projects.machineStepSetUp')}>
            {!isApproved && !request && <div className="runner-step-sub">{t('projects.machineStepSetUpWaiting')}</div>}
          </Step>

          <Step n={2} state={isApproved ? 'done' : 'current'} title={isApproved ? t('projects.machineStepApproved') : t('projects.machineStepApprove')}>
            {!isApproved && !request && (
              <>
                <div className="runner-step-sub">{t('projects.machineStepApproveHelp')}</div>
                {codeOpen ? (
                  codeForm
                ) : (
                  <button type="button" className="runner-link runner-code-open" onClick={() => setCodeOpen(true)}>
                    {t('sessions.welcomeNoBrowser')}
                  </button>
                )}
              </>
            )}
            {!isApproved && requestCard}
            {!isApproved && codeNoteLine}
          </Step>

          <Step
            n={3}
            state={connected ? 'done' : slowToConnect ? 'warn' : approved ? 'waiting' : 'later'}
            title={connected ? stepOnline(connected.name, t) : slowToConnect ? notOnlineTitle(approved!.name, t) : t('common.online')}
          >
            {connected && <div className="runner-step-sub">{inSettings ? t('settings.machineSetupRegisterNextInSettings') : t('settings.machineSetupRegisterNext')}</div>}
            {slowToConnect && onlineTrouble}
          </Step>

          <Step n={4} state={connected ? 'done' : 'later'} title={t('projects.machineStepEngines')}>
            {connected && (
              <>
                {engines && engines.length > 0 ? (
                  <dl className="runner-engines">
                    {CHECKED_ENGINES.map((engine) => {
                      const status = engineStatus(engines, engine, t);
                      return (
                        <div key={engine}>
                          <dt>{ENGINE_CLI_NAME[engine]}</dt>
                          <dd className={status.ok ? 'ok' : undefined}>{status.label}</dd>
                        </div>
                      );
                    })}
                  </dl>
                ) : (
                  <div className="runner-step-sub">{t('projects.machineStepEnginesWaiting')}</div>
                )}
                <div className="runner-done-row">
                  {/* The machine alone can't do anything yet: sessions and tasks both hang off a workspace,
                      and run on a CLI signed in there, so the real next step is its new session page, whose
                      card asks for both. */}
                  <button
                    className="runner-done-btn"
                    onClick={() => navigate(machineDraftPath(connected.id))}
                    type="button"
                  >
                    {t('settings.machineSetupStartASession')}
                  </button>
                  {inSettings && (
                    <Button onClick={() => navigate(`/settings/machines/${encodeId(connected.id)}`)}>{t('projects.machineSettings')}</Button>
                  )}
                </div>
              </>
            )}
          </Step>
        </div>

        {!connected && !slowToConnect && (
          <div className="runner-trouble-entry">
            {troubleOpen ? (
              setupTrouble
            ) : (
              <button type="button" className="runner-link runner-help-link" onClick={() => setTroubleOpen(true)}>
                {t('sessions.welcomeHavingTrouble')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
