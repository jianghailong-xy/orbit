import {
  AndroidOutlined,
  AppstoreOutlined,
  ArrowUpOutlined,
  BookOutlined,
  CalendarOutlined,
  CheckOutlined,
  CopyOutlined,
  DownOutlined,
  DownloadOutlined,
  FolderOutlined,
  LaptopOutlined,
  MessageOutlined,
  QrcodeOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import {
  AgentProvider,
  ALL_ENGINES,
  ANDROID_MIN_OS,
  ENGINE_CLI_NAMES,
  IOS_APP_STORE_URL,
  IOS_MIN_OS,
  MACOS_MIN_OS,
  PRICE_LIST,
  type LatestClientsResponse,
} from '@orbit/shared';
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { EngineTile } from '../components/ProviderGallery';
import { OrbitMark } from '../components/OrbitMark';
import { copyText } from '../lib/clipboard';
import { HOME_ORIGIN, homeSeo } from '../lib/homeSeo';
import { homeTranslator } from '@orbit/shared/i18n/home';
import { encodeQr, qrSvgPath } from '../lib/qrCode';
import { runnerInstallCommandUnix, runnerInstallCommandWindows } from '../lib/runnerCopy';
import { detectVisitorPlatform, type VisitorPlatform } from '../lib/visitorPlatform';
import { welcomeAgentPrompt } from '../lib/welcomeCopy';
import { AppleMark } from './LoginPage';
import './HomePage.css';

declare const __PUBLIC_ORIGIN__: string;

/**
 * The origin the install commands name: the one this page was opened at. The prerendered page (dist/home.html) has no
 * window, so it names the deployment's own PUBLIC_ORIGIN.
 */
const INSTALL_ORIGIN = typeof window !== 'undefined' ? window.location.origin : __PUBLIC_ORIGIN__;

const HomeLanguage = createContext(homeTranslator('en'));
type HomeTranslator = ReturnType<typeof homeTranslator>;

const INTERACTIVE_FOR_SPACE =
  'button, summary, input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="dialog"]';
const EDITABLE_FOR_PAGE =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"]';
const TARGET_TTL_MS = 1000;

type PinSpan = { start: number; travel: number; stageHeight: number; stageFits: boolean };
type Scene = 'project' | 'machines' | 'cloud' | 'you';

/** The four views the hero's window can show, and the line under each. */
const getScenes = (t: HomeTranslator): Array<{ id: Scene; label: string; caption: string }> => [
  { id: 'project', label: t('projectTab'), caption: t('projectCaption') },
  {
    id: 'cloud',
    label: 'Orbit Cloud',
    caption: t('cloudCaption'),
  },
  { id: 'machines', label: t('yourMachines'), caption: t('machinesCaption') },
  { id: 'you', label: t('whatNeedsYou'), caption: t('attentionCaption') },
];

type DotKind = 'idle' | 'on' | 'run' | 'wait';

function Dot({ kind = 'idle' }: { kind?: DotKind }) {
  return <i className={`home-dot home-dot--${kind}`} />;
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="home-chip">{children}</span>;
}

/** One finished step of an agent's work: the tool it called, if it has a name worth showing, and what came back. */
function Step({ tool, children }: { tool?: string; children: ReactNode }) {
  return (
    <div className="home-step">
      <CheckOutlined />
      {tool && <Chip>{tool}</Chip>}
      <span>{children}</span>
    </div>
  );
}

/** A request card as a session shows one: what it asks of you in the amber bar, then the question and its buttons. */
function RequestCard({ kind, settled, children }: { kind: string; settled?: boolean; children: ReactNode }) {
  return (
    <div className={settled ? 'home-card home-card--done' : 'home-card'}>
      <div className="home-card-title">
        <Dot kind={settled ? 'on' : 'wait'} />
        {kind}
      </div>
      <div className="home-card-body">{children}</div>
    </div>
  );
}

type ChoiceOption = 'recommended' | 'other';

/** A decision's options as the card lists them: the recommended one is marked, and chosen until you pick another. */
function Choices({
  recommended,
  other,
  selected,
  answered,
  onSelect,
  onSubmit,
}: {
  recommended: string;
  other: string;
  selected: ChoiceOption;
  answered: ChoiceOption | null;
  onSelect: (choice: ChoiceOption) => void;
  onSubmit: () => void;
}) {
  const t = useContext(HomeLanguage);
  if (answered) {
    return (
      <div className="home-choice-done">
        <CheckOutlined />
        <span>{answered === 'recommended' ? recommended : other}</span>
      </div>
    );
  }

  const onRadioKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      onSelect(selected === 'recommended' ? 'other' : 'recommended');
    }
  };

  return (
    <>
      <div className="home-choices" role="radiogroup" aria-label={t('decisionOptions')}>
        <button
          type="button"
          role="radio"
          aria-checked={selected === 'recommended'}
          className={selected === 'recommended' ? 'home-choice home-choice--on' : 'home-choice'}
          onClick={() => onSelect('recommended')}
          onKeyDown={onRadioKeyDown}
        >
          <i aria-hidden="true" />
          <span>{recommended}</span>
          <span className="home-tag">{t('recommended')}</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={selected === 'other'}
          className={selected === 'other' ? 'home-choice home-choice--on' : 'home-choice'}
          onClick={() => onSelect('other')}
          onKeyDown={onRadioKeyDown}
        >
          <i aria-hidden="true" />
          <span>{other}</span>
        </button>
      </div>
      <div className="home-opts">
        <button type="button" className="home-btn home-btn--pri" onClick={onSubmit}>
          {t('sendAnswer')}
        </button>
      </div>
    </>
  );
}

type DemoEntry = {
  id: number;
  role: 'user' | 'agent';
  work?: string;
  body: ReactNode;
};

function DemoTranscript({ entries }: { entries: DemoEntry[] }) {
  return (
    <>
      {entries.map((entry) =>
        entry.role === 'user' ? (
          <div key={entry.id} className="home-me home-demo-entry">
            {entry.body}
          </div>
        ) : (
          <div key={entry.id} className="home-demo-reply">
            {entry.work && <p className="home-work">{entry.work}</p>}
            <p>{entry.body}</p>
          </div>
        ),
      )}
    </>
  );
}

function projectDemoReply(t: HomeTranslator, input: string, answered: ChoiceOption | null): { work: string; body: ReactNode } {
  const lower = input.toLowerCase();
  const signInCta = (
    <>
      {' '}
      <Link className="home-demo-link" to="/login">
        {t('startForFreeInOrbit')}
      </Link>
    </>
  );

  if (/\b(v1|webhook|keep|remove|deprecat)/.test(lower)) {
    return {
      work: t('previewRoutedToBuildServer'),
      body: (
        <>
          {answered
            ? t('webhookForward')
            : t('webhookGuidance')}
          <code>build-server</code>
          {answered ? t('webhookForwardEnd') : t('webhookGuidanceEnd')}
          {signInCta}
        </>
      ),
    };
  }
  if (/\b(test|postgres|pg|ios|mobile|mac|cloud|docs?)/.test(lower)) {
    return {
      work: t('previewCheckedActiveSessions'),
      body: (
        <>
          {t('testLocations')} <code>mac-studio</code>
          {t('testLocationsEnd')}
          {signInCta}
        </>
      ),
    };
  }
  if (/\b(pause|stop|hold|cancel|wait)/.test(lower)) {
    return {
      work: t('previewSteeringCoordinator'),
      body: (
        <>
          {t('pauseReply')}
          {signInCta}
        </>
      ),
    };
  }
  if (/\b(status|progress|how|eta|done|finish)/.test(lower)) {
    return {
      work: t('previewChecked6Tasks'),
      body: (
        <>
          {t('statusReply')}<code>build-server</code>{t('statusReplyTests')}
          <code>mac-studio</code>{t('statusReplyEnd')}
          {signInCta}
        </>
      ),
    };
  }
  return {
    work: t('previewQueuedForCoordinator'),
    body: (
      <>
        {t('coordinatorReply')}
        {signInCta}
      </>
    ),
  };
}

function Composer({
  placeholder,
  onSend,
  inputRef,
  device,
}: {
  placeholder: string;
  onSend: (text: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Set where the composer sits inside a drawn device, which is tighter; a phone's row also drops the mode. */
  device?: 'desktop' | 'phone';
}) {
  const t = useContext(HomeLanguage);
  const [draft, setDraft] = useState('');
  const canSend = draft.trim().length > 0;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    onSend(text);
  };

  return (
    <form className={device ? 'home-mcomposer' : 'home-composer'} onSubmit={handleSubmit}>
      <input
        ref={inputRef}
        type="text"
        className="home-composer-input"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        enterKeyHint="send"
        autoComplete="off"
      />
      <div className={device ? 'home-mcomposer-row' : 'home-composer-row'}>
        <span aria-hidden="true">+</span>
        {device !== 'phone' && <span>{t('auto')}</span>}
        <span className="home-mono">Claude Code</span>
        <button type="submit" className="home-send" disabled={!canSend} aria-label={t('sendMessage')}>
          <ArrowUpOutlined />
        </button>
      </div>
    </form>
  );
}

const MACHINES: Array<{ name: string; os: string }> = [
  { name: 'build-server', os: 'linux' },
  { name: 'mac-studio', os: 'macos' },
  { name: 'win-dev', os: 'windows' },
  { name: 'Orbit Cloud', os: 'cloud' },
];

const CLOUD_PREVIEW_ENGINES = ALL_ENGINES.slice(0, 6);
const CLOUD_MORE_ENGINES = ALL_ENGINES.length - CLOUD_PREVIEW_ENGINES.length;
const WIKI_PREVIEW_ENGINES = ALL_ENGINES.slice(0, 5);

/** The sessions the Wiki section's picture starts from: each on its own engine and machine, each learning one thing. */
const getWikiSessions = (t: HomeTranslator): Array<{ engine: AgentProvider; title: string; machine: string; verb: string; kind: string }> => [
  { engine: AgentProvider.OPENCODE, title: t('fixTheFlakyCheckoutTest'), machine: 'build-server', verb: t('learned'), kind: t('pitfall') },
  { engine: AgentProvider.CODEX, title: t('smokeTestTheWindowsInstaller'), machine: 'win-dev', verb: t('learned'), kind: t('recipe') },
  { engine: AgentProvider.CLAUDE, title: t('queueWebhooks'), machine: 'mac-studio', verb: t('made'), kind: t('decision') },
];
const CLOUD_POOL_SEGMENTS = Array.from({ length: 16 }, (_, i) => (i < 8 ? 'hi' : i < 12 ? 'mid' : 'idle'));

/** Monochrome single-color Orbit mark on the homepage. */
function OrbitHomeMark() {
  return <OrbitMark className="home-logo" />;
}

function Sidebar({ on }: { on: string }) {
  const t = useContext(HomeLanguage);
  const item = (label: string, icon: ReactNode) => (
    <div className={`home-item${on === label ? ' home-item--on' : ''}`}>
      {icon}
      {label}
    </div>
  );
  return (
    <aside className="home-side">
      <div className="home-side-app">
        <OrbitHomeMark />
        Orbit
      </div>
      {item(t('sessions'), <MessageOutlined />)}
      {item(t('projects'), <AppstoreOutlined />)}
      {item(t('tasks'), <UnorderedListOutlined />)}
      {item(t('scheduled'), <CalendarOutlined />)}
      {item(t('wiki'), <BookOutlined />)}
      {item(t('drive'), <FolderOutlined />)}
      <div className="home-group">{t('machines')}</div>
      {MACHINES.map((m) => (
        <div key={m.name} className={`home-item${on === m.name ? ' home-item--on' : ''}`}>
          <Dot kind="on" />
          {m.name}
          <span className="home-os">{m.os}</span>
        </div>
      ))}
    </aside>
  );
}

/** The project's tasks: where each one sits in the graph (percent across, and vertical midpoint in the 494-unit viewBox). */
const getTasks = (t: HomeTranslator): Array<{ title: string; state: 'done' | 'run' | 'idle'; left: string; midY: number; detail: ReactNode }> => [
  { title: t('apiRateLimits'), state: 'done', left: '2.2%', midY: 247, detail: t('doneEvidenceConfirmed') },
  { title: t('queueWebhooks'), state: 'run', left: '35%', midY: 117, detail: <Chip>build-server · Codex</Chip> },
  { title: t('integrationTestsOnPostgres16'), state: 'run', left: '35%', midY: 247, detail: <Chip>Orbit Cloud · Claude Code</Chip> },
  { title: t('buildIosClient'), state: 'run', left: '35%', midY: 377, detail: <Chip>mac-studio · Claude Code</Chip> },
  { title: t('updateTheAPIDocs'), state: 'idle', left: '67.8%', midY: 182, detail: t('waitsFor1Task') },
  { title: t('finalCheckTheFullSuite'), state: 'idle', left: '67.8%', midY: 332, detail: t('waitsFor3Tasks') },
];

function ProjectScene() {
  const t = useContext(HomeLanguage);
  const tasks = useMemo(() => getTasks(t), [t]);
  const [selected, setSelected] = useState<ChoiceOption>('recommended');
  const [answered, setAnswered] = useState<ChoiceOption | null>(null);
  const [entries, setEntries] = useState<DemoEntry[]>([]);
  const nextIdRef = useRef(1);
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (answered === null && entries.length === 0) return;
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [answered, entries]);

  const handleDecisionSubmit = () => {
    setAnswered(selected);
    const id = nextIdRef.current++;
    setEntries((prev) => [
      ...prev,
      {
        id,
        role: 'agent',
        work: t('decisionRecorded'),
        body:
          selected === 'recommended' ? (
            <>
              {t('keepWebhook')}{' '}
              <code>build-server</code> {t('keepWebhookDetails')}
            </>
          ) : (
            <>
              {t('removeWebhook')} <code>build-server</code> {t('removeWebhookDetails')}
            </>
          ),
      },
    ]);
  };

  const handleSend = (text: string) => {
    const userId = nextIdRef.current++;
    const replyId = nextIdRef.current++;
    const reply = projectDemoReply(t, text, answered);
    setEntries((prev) => [
      ...prev,
      { id: userId, role: 'user', body: text },
      { id: replyId, role: 'agent', work: reply.work, body: reply.body },
    ]);
  };

  const handleReset = () => {
    setSelected('recommended');
    setAnswered(null);
    setEntries([]);
  };

  const hasInteracted = answered !== null || entries.length > 0;

  return (
    <>
      <Sidebar on={t('projects')} />
      <section className="home-main">
        <div className="home-head">
          <span className="home-crumb">{t('projectsCrumb')}</span>
          <b>{t('billingAPIV2')}</b>
          <div className="home-counts">
            <span>
              <Dot kind="on" />{t('status1Done')}
            </span>
            <span>
              <Dot kind="run" />{t('status3Running')}
            </span>
            <span>
              <Dot />{t('status2WaitingOnOthers')}
            </span>
          </div>
        </div>
        <div className="home-graph">
          {/* Each edge leaves a task's right side at its vertical midpoint and enters the next column the same way. */}
          <svg viewBox="0 0 100 494" preserveAspectRatio="none" aria-hidden="true">
            <path className="home-edge--done" d="M32.2 247 H33.6 V117 H35" />
            <path className="home-edge--done" d="M32.2 247 H35" />
            <path className="home-edge--done" d="M32.2 247 H33.6 V377 H35" />
            <path d="M65 117 H66.4 V182 H67.8" />
            <path d="M65 117 H66.4 V332 H67.8" />
            <path d="M65 247 H66.4 V332 H67.8" />
            <path d="M65 377 H66.4 V332 H67.8" />
          </svg>
          {tasks.map((t) => (
            <div
              key={t.title}
              className={`home-node home-node--${t.state}`}
              style={{
                left: t.left,
                top: `calc(${((t.midY / 494) * 100).toFixed(4)}% - var(--home-node-h, 76px) / 2)`,
              }}
            >
              <div className="home-node-title">{t.title}</div>
              <p>{t.detail}</p>
            </div>
          ))}
        </div>
        <div className="home-foot">
          <span className="home-foot-label">{t('runningOn')}</span>
          <span>
            <Dot kind="run" />
            build-server
          </span>
          <span>
            <Dot kind="run" />
            mac-studio
          </span>
          <span>
            <Dot kind="run" />
            Orbit Cloud
          </span>
          <span>
            <Dot kind="on" />
            {t('winDevIdle')}
          </span>
        </div>
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>{t('coordinator')}</b>
          {hasInteracted ? (
            <button type="button" className="home-demo-reset" onClick={handleReset}>
              {t('reset')}
            </button>
          ) : (
            <span className="home-tag home-tag--live">
              <Dot kind="run" />{t('status3AgentsWorking')}
            </span>
          )}
        </div>
        <div ref={threadRef} className="home-thread">
          <div className="home-me">
            {t('billingGoal')}
          </div>
          <p className="home-work">{t('billingProgress')}</p>
          <p>
            {t('billingSummary')} <code>build-server</code>,{' '}
            <code>mac-studio</code> {t('billingSummaryEnd')}
          </p>
          <RequestCard kind={answered ? t('decisionAnswered') : t('decisionForYou')} settled={answered !== null}>
            <p>{t('webhookQuestion')}</p>
            <Choices
              recommended={t('keepItForOneRelease')}
              other={t('removeItNow')}
              selected={selected}
              answered={answered}
              onSelect={setSelected}
              onSubmit={handleDecisionSubmit}
            />
          </RequestCard>
          <DemoTranscript entries={entries} />
        </div>
        <Composer placeholder={t('messageTheCoordinator')} onSend={handleSend} />
      </section>
    </>
  );
}

function MachinesScene() {
  const t = useContext(HomeLanguage);
  const [approved, setApproved] = useState(false);

  return (
    <>
      <Sidebar on="build-server" />
      <section className="home-main">
        <div className="home-head">
          <span className="home-crumb">{t('machinesCrumb')}</span>
          <b>build-server</b>
          <div className="home-counts">
            <span>
              <Dot kind="on" />
              {t('online')}
            </span>
            <span>Linux</span>
            <span>{t('fourSessions')}</span>
          </div>
        </div>
        <div className="home-specs">
          <div className="home-spec">
            <span>{t('host')}</span>
            <strong>{t('ubuntu240416Cores')}</strong>
          </div>
          <div className="home-spec">
            <span>{t('connection')}</span>
            <strong>{t('outboundRunnerV042')}</strong>
          </div>
          <div className="home-spec">
            <span>{t('workspaces')}</span>
            <strong>{t('status3GitCheckoutsReady')}</strong>
          </div>
          <div className="home-spec">
            <span>{t('toolchains')}</span>
            <strong>Docker · Postgres 16 · Go</strong>
          </div>
        </div>
        <div className="home-rows">
          <div className="home-list-group">{t('activeSessions')}</div>
          <div className="home-row">
            <Dot kind="run" />
            <b>{t('queueWebhooks')}</b>
            <Chip>Codex</Chip>
            <span className="home-row-sub">billing-api · orbit/webhooks-queue</span>
            <span className="home-row-right">{t('running12Min')}</span>
          </div>
          <div className="home-row">
            <Dot kind="run" />
            <b>{t('fixTheFlakyCheckoutTest')}</b>
            <Chip>Claude Code</Chip>
            <span className="home-row-sub">billing-api · orbit/fix-checkout</span>
            <span className="home-row-right">{t('running3Min')}</span>
          </div>
          <div className="home-row">
            <Dot kind="wait" />
            <b>{t('rotateTheStagingDeployKey')}</b>
            <Chip>Claude Code</Chip>
            <span className="home-row-sub">{t('infraAwaitingSecret')}</span>
            <span className="home-row-right home-row-right--wait">{t('keyNeeded')}</span>
          </div>
          <div className="home-row">
            <Dot />
            <b>{t('nightlyDependencyCheck')}</b>
            <Chip>OpenCode</Chip>
            <span className="home-row-sub">docs-site · main</span>
            <span className="home-row-right">{t('scheduledFinished0210')}</span>
          </div>
          <div className="home-list-group">{t('attachedWorkspaces')}</div>
          <div className="home-row">
            <FolderOutlined />
            <b>~/src/billing-api</b>
            <Chip>{t('threeWorktrees')}</Chip>
            <span className="home-row-sub">git@github.com:acme/billing-api</span>
            <span className="home-row-right">{t('status2RunningClean')}</span>
          </div>
          <div className="home-row">
            <FolderOutlined />
            <b>~/src/infra</b>
            <Chip>{t('oneWorktree')}</Chip>
            <span className="home-row-sub">{t('stagingEnvironmentRunners')}</span>
            <span className="home-row-right">{t('oneWaiting')}</span>
          </div>
        </div>
        <div className="home-foot">
          <span className="home-foot-label">{t('enginesOnThisMachine')}</span>
          <Chip>Claude Code</Chip>
          <Chip>Codex</Chip>
          <Chip>OpenCode</Chip>
          <span>{t('theirSignInsStayHere')}</span>
        </div>
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>{t('addAMachine')}</b>
          {approved && (
            <button type="button" className="home-demo-reset" onClick={() => setApproved(false)}>
              {t('reset')}
            </button>
          )}
        </div>
        <div className="home-stack">
          <div className="home-stack-head">{t('installOnUnix')}</div>
          <div className="home-cmd">{runnerInstallCommandUnix(INSTALL_ORIGIN)}</div>
          <div className="home-stack-head">{t('onWindowsInPowerShell')}</div>
          <div className="home-cmd">{runnerInstallCommandWindows(INSTALL_ORIGIN)}</div>
          <div className="home-stack-head">{t('installWithAgent')}</div>
          <p>{t('agentSetupInstructions')}</p>
          <RequestCard kind={approved ? t('machineApproved') : t('approveMachineQuestion')} settled={approved}>
            {approved ? (
              <div className="home-choice-done">
                <CheckOutlined />
                <span>
                  <b>mac-mini</b> {t('isApprovedAndOnline')}
                </span>
              </div>
            ) : (
              <>
                <p>
                  <b>mac-mini</b> {t('machineApprovalWarning')}
                </p>
                <div className="home-opts">
                  <button type="button" className="home-btn home-btn--pri" onClick={() => setApproved(true)}>
                    {t('approve')}
                  </button>
                </div>
                <p className="home-rec">{t('machineApprovalRequired')}</p>
              </>
            )}
          </RequestCard>
        </div>
      </section>
    </>
  );
}

function CloudScene() {
  const t = useContext(HomeLanguage);
  const [entries, setEntries] = useState<DemoEntry[]>([]);
  const nextIdRef = useRef(1);
  const talkRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (entries.length === 0) return;
    const el = talkRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const handleSend = (text: string) => {
    const userId = nextIdRef.current++;
    const replyId = nextIdRef.current++;
    setEntries((prev) => [
      ...prev,
      { id: userId, role: 'user', body: text },
      {
        id: replyId,
        role: 'agent',
        work: t('previewOrbitCloud'),
        body: (
          <>
            {t('cloudDemoReply')}{' '}
            <Link className="home-demo-link" to="/login">
              {t('tryOrbitCloud')}
            </Link>
          </>
        ),
      },
    ]);
  };

  return (
    <>
      <Sidebar on="Orbit Cloud" />
      <section className="home-main">
        <div className="home-head">
          <span className="home-crumb">{t('orbitCloud')}</span>
          <b>{t('integrationTestsOnPostgres16')}</b>
          {entries.length > 0 ? (
            <button type="button" className="home-demo-reset" onClick={() => setEntries([])}>
              {t('reset')}
            </button>
          ) : (
            <span className="home-tag home-tag--live">
              <Dot kind="run" />
              {t('running')}
            </span>
          )}
        </div>
        <div ref={talkRef} className="home-talk">
          <div className="home-me">{t('postgresRequest')}</div>
          <p className="home-work">{t('workedFor6m12s')}</p>
          <Step tool="sandbox_create">{t('sandboxClaimed')}</Step>
          <Step>{t('postgresResult')}</Step>
          <Step tool="drive_put">Reports/pg16-run.md</Step>
          <Step tool="sandbox_stop">{t('returnedTheSandboxComputeDisk')}</Step>
          <p className="home-say">
            {t('invoiceFailures')}
          </p>
          <div className="home-talk-artifact">
            <FolderOutlined />
            <b>Reports/pg16-run.md</b>
            <Chip>~/Drive</Chip>
            <span className="home-row-right">{t('status212Passed2Failed')}</span>
          </div>
          <DemoTranscript entries={entries} />
        </div>
        <Composer placeholder={t('reply')} onSend={handleSend} />
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>Orbit Cloud</b>
          <span className="home-tag home-tag--ok">
            <Dot kind="on" />
            {t('awake')}
          </span>
        </div>
        <div className="home-stack">
          <div className="home-stack-head">{t('cloudMachine')}</div>
          <div className="home-row">
            <span className="home-meta">{t('environment')}</span>
            <span className="home-row-right home-row-right--strong">{t('reposSignIns9CLIs')}</span>
          </div>
          <div className="home-row">
            <span className="home-meta">{t('whenIdle')}</span>
            <span className="home-row-right home-row-right--strong">{t('sleepsAfterAnHour')}</span>
          </div>
          <div className="home-row">
            <span className="home-meta">{t('wakesOn')}</span>
            <span className="home-row-right home-row-right--strong">{t('wakeTriggers')}</span>
          </div>
          <div className="home-stack-head">{t('sandboxes')}</div>
          <div className="home-row">
            <Dot />
            <Chip>{t('linux4Cores')}</Chip>
            <span className="home-row-right">{t('returnedDiskKept30d')}</span>
          </div>
          <div className="home-row">
            <Dot />
            <Chip>android</Chip>
            <span className="home-row-right">{t('returnedAfterAPKCheck')}</span>
          </div>
          <div className="home-stack-head">{t('drive')}</div>
          <div className="home-row">
            <FolderOutlined />
            <b>{t('reports')}</b>
            <span className="home-row-right">{t('pg16RunMdJustNow')}</span>
          </div>
          <div className="home-row">
            <FolderOutlined />
            <b>{t('specs')}</b>
            <span className="home-row-right">{t('status2ItemsToday')}</span>
          </div>
        </div>
      </section>
    </>
  );
}

function YouScene() {
  const t = useContext(HomeLanguage);
  const [confirmed, setConfirmed] = useState(false);
  const [entries, setEntries] = useState<DemoEntry[]>([]);
  const nextIdRef = useRef(1);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!confirmed && entries.length === 0) return;
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [confirmed, entries]);

  const handleConfirm = () => {
    setConfirmed(true);
    const id = nextIdRef.current++;
    setEntries((prev) => [
      ...prev,
      {
        id,
        role: 'agent',
        work: t('taskConfirmedUnblockedDownstreamWork'),
        body: t('taskConfirmedReply'),
      },
    ]);
  };

  const handleSend = (text: string) => {
    const userId = nextIdRef.current++;
    const replyId = nextIdRef.current++;
    setEntries((prev) => [
      ...prev,
      { id: userId, role: 'user', body: text },
      {
        id: replyId,
        role: 'agent',
        work: t('previewRoutedToSession'),
        body: (
          <>
            {t('followUpReply')}{' '}
            <Link className="home-demo-link" to="/login">
              {t('signInToTryOrbit')}
            </Link>
          </>
        ),
      },
    ]);
  };

  const handleReset = () => {
    setConfirmed(false);
    setEntries([]);
  };

  const hasInteracted = confirmed || entries.length > 0;

  return (
    <>
      <Sidebar on={t('sessions')} />
      <section className="home-main">
        <div className="home-head">
          <b>{t('openSessions')}</b>
          <div className="home-counts">
            <span>
              <Dot kind="wait" />
              {confirmed ? t('twoNeedYou') : t('threeNeedYou')}
            </span>
            <span>
              <Dot kind="run" />{t('status3Running')}
            </span>
          </div>
        </div>
        <div className="home-rows">
          <div className="home-list-group">{t('waitingOnYou')}</div>
          <div className="home-row">
            <Dot kind="wait" />
            <b>{t('billingCoordinator')}</b>
            <Chip>Orbit Cloud · Claude Code</Chip>
            <span className="home-row-sub">{t('v1WebhookDeprecationChoice')}</span>
            <span className="home-row-right home-row-right--wait">{t('decisionForYou')}</span>
          </div>
          <div className="home-row">
            <Dot kind="wait" />
            <b>{t('rotateTheStagingDeployKey')}</b>
            <Chip>build-server · Claude Code</Chip>
            <span className="home-row-sub">{t('stagingSSHDeployKey')}</span>
            <span className="home-row-right home-row-right--wait">{t('keyNeeded')}</span>
          </div>
          <div className="home-row home-item--on">
            <Dot kind={confirmed ? 'on' : 'wait'} />
            <b>{t('apiRateLimits')}</b>
            <Chip>build-server · Codex</Chip>
            <span className="home-row-sub">{t('status3AcceptanceChecksReady')}</span>
            <span className={confirmed ? 'home-row-right' : 'home-row-right home-row-right--wait'}>
              {confirmed ? t('confirmedDone') : t('confirmForYou')}
            </span>
          </div>
          <div className="home-list-group">{t('runningAutonomously')}</div>
          <div className="home-row">
            <Dot kind="run" />
            <b>{t('queueWebhooks')}</b>
            <Chip>build-server · Codex</Chip>
            <span className="home-row-sub">{t('workerRetryDeadLetterTests')}</span>
            <span className="home-row-right">{t('running')}</span>
          </div>
          <div className="home-row">
            <Dot kind="run" />
            <b>{t('integrationTestsOnPostgres16')}</b>
            <Chip>Orbit Cloud · Claude Code</Chip>
            <span className="home-row-sub">{t('status4CoreLinuxSandbox214')}</span>
            <span className="home-row-right">{t('running')}</span>
          </div>
          <div className="home-row">
            <Dot kind="run" />
            <b>{t('buildIosClient')}</b>
            <Chip>mac-studio · Claude Code</Chip>
            <span className="home-row-sub">{t('xcodeSimulator148Passed')}</span>
            <span className="home-row-right">{t('running')}</span>
          </div>
        </div>
        <div className="home-foot">
          <span>{t('thereIsNoSeparateInbox')}</span>
        </div>
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>{t('apiRateLimits')}</b>
          {hasInteracted && (
            <button type="button" className="home-demo-reset" onClick={handleReset}>
              {t('reset')}
            </button>
          )}
        </div>
        <div ref={threadRef} className="home-thread">
          <p className="home-work">{t('workedFor18m3Commits')}</p>
          <p>
            {t('limitsReply')} <code>429</code>{t('limitsReplyEnd')}
          </p>
          <RequestCard kind={confirmed ? t('confirmedDone') : t('confirmForYou')} settled={confirmed}>
            <p>{t('confirmThisTaskIsDone')}</p>
            <span className="home-card-label">{t('acceptanceCriteria')}</span>
            <ul>
              <li>
                <CheckOutlined />
                {t('overLimitCheck')}
              </li>
              <li>
                <CheckOutlined />
                {t('perKeyCheck')}
              </li>
              <li>
                <CheckOutlined />
                {t('limitsDocsCheck')}
              </li>
            </ul>
            {confirmed ? (
              <div className="home-choice-done">
                <CheckOutlined />
                <span>{t('confirmedDone')}</span>
              </div>
            ) : (
              <div className="home-opts">
                <button type="button" className="home-btn home-btn--pri" onClick={handleConfirm}>
                  {t('confirmDone')}
                </button>
                <button type="button" className="home-btn" onClick={() => inputRef.current?.focus()}>
                  {t('chatAboutThis')}
                </button>
              </div>
            )}
          </RequestCard>
          <DemoTranscript entries={entries} />
        </div>
        <Composer placeholder={t('reply')} onSend={handleSend} inputRef={inputRef} />
      </section>
    </>
  );
}

const SCENE_VIEW: Record<Scene, () => ReactNode> = {
  project: ProjectScene,
  machines: MachinesScene,
  cloud: CloudScene,
  you: YouScene,
};

const PREVIEW_HOST = 'p-5173-78e11fce….orbitd.app';
const SERVICE_HOST = 'p-8080-bb703218….orbitd.app';

/** An address bar as a panel draws one: the padlock, the HTTPS address, and what stands beside it. */
function UrlBar({ host, children }: { host: string; children?: ReactNode }) {
  const t = useContext(HomeLanguage);
  return (
    <div className="home-url">
      <svg viewBox="0 0 12 14" width="10" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <rect x="1" y="6" width="10" height="7" rx="1.4" />
        <path d="M3.4 6V3.6a2.6 2.6 0 0 1 5.2 0V6" />
      </svg>
      <span className="home-url-text">
        https://<b>{host}</b>
      </span>
      <span className="home-url-end">
        {children}
        <span className="home-url-open">{t('open')}</span>
      </span>
    </div>
  );
}

/** The two ways a sandbox gets an address: a preview you may open to others, and an app that stays up. */
function DeploysDemo() {
  const t = useContext(HomeLanguage);
  const [access, setAccess] = useState<'asking' | 'public' | 'owner'>('asking');
  const isPublic = access === 'public';

  return (
    <div className="home-two">
      <div className="home-panel">
        <div className="home-panel-head home-deploy-head">
          <b>{t('previewURL')}</b>
          <span className="home-deploy-name">{t('billingUiLinuxSandbox')}</span>
          {access !== 'asking' && (
            <button type="button" className="home-demo-reset" onClick={() => setAccess('asking')}>
              {t('reset')}
            </button>
          )}
          <span className={isPublic ? 'home-tag home-tag--live' : 'home-tag home-tag--ok'}>
            <Dot kind={isPublic ? 'run' : 'on'} />
            {isPublic ? t('public30m') : t('ownerOnly')}
          </span>
        </div>
        <div className="home-panel-body home-deploy-body">
          <Step tool="sandbox_expose">{t('port5173LiveViteHMR')}</Step>
          <UrlBar host={PREVIEW_HOST} />
          <RequestCard
            kind={access === 'asking' ? t('makePreviewPublic') : isPublic ? t('previewIsPublic') : t('keptOwnerOnly')}
            settled={access !== 'asking'}
          >
            {access === 'asking' ? (
              <>
                <p>
                  {t('openPreview')} <code>{PREVIEW_HOST}</code> {t('toAnyoneWithTheLink')}
                </p>
                <div className="home-opts">
                  <button type="button" className="home-btn home-btn--pri" onClick={() => setAccess('public')}>
                    {t('allowPublic30m')}
                  </button>
                  <button type="button" className="home-btn" onClick={() => setAccess('owner')}>
                    {t('keepPrivate')}
                  </button>
                </div>
              </>
            ) : (
              <p>
                {isPublic ? t('anyoneWithTheLinkCan') : t('onlyYouCanOpen')}
                <code>{PREVIEW_HOST}</code>
                {isPublic ? t('for30Minutes') : '.'}
              </p>
            )}
            <p className="home-rec">{t('publicLinkWarning')}</p>
          </RequestCard>
        </div>
        <div className="home-panel-foot">
          {t('previewIsolation')}
        </div>
      </div>
      <div className="home-panel">
        <div className="home-panel-head home-deploy-head">
          <b>{t('hostedApp')}</b>
          <span className="home-deploy-name">invoice-webhook</span>
          <span className="home-tag home-tag--ok">
            <Dot kind="on" />
            {t('healthy')}
          </span>
        </div>
        <div className="home-panel-body home-deploy-body">
          <UrlBar host={SERVICE_HOST}>
            <Chip>{t('v2Live')}</Chip>
          </UrlBar>
          <div className="home-deploy-rows">
            <div className="home-row">
              <Dot kind="on" />
              <span className="home-deploy-key">{t('lifecycle')}</span>
              <span className="home-row-right home-row-right--strong">{t('outlivesSessionAutoRestarts')}</span>
            </div>
            <div className="home-row">
              <Dot kind="run" />
              <span className="home-deploy-key">{t('secrets')}</span>
              <Chip>STRIPE_SECRET</Chip>
              <span className="home-row-right">{t('writeOnlyInRAM')}</span>
            </div>
            <div className="home-row">
              <Dot />
              <span className="home-deploy-key">{t('deploy')}</span>
              <span className="home-row-right">{t('recreateCutoverBrief503Retry')}</span>
            </div>
          </div>
          <div className="home-log">
            <div className="home-log-head">
              <span>{t('serviceLogsLiveTail')}</span>
              <span>{t('redactedInContainer')}</span>
            </div>
            <div className="home-log-line">02:14:21Z APP_BOOT version=v2 port=8080</div>
            <div className="home-log-line">
              02:14:22Z POST /webhook <span className="home-log-ok">200 OK</span> key=<mark>[REDACTED]</mark>
            </div>
          </div>
        </div>
        <div className="home-panel-foot">{t('secretsNotice')}</div>
      </div>
    </div>
  );
}

const LANDING_DIFF: Array<{ kind: 'file' | 'del' | 'add'; text: string }> = [
  { kind: 'file', text: 'src/billing/limits.ts' },
  { kind: 'del', text: '- const key = req.ip;' },
  { kind: 'add', text: '+ const key = req.apiKey.id;' },
  { kind: 'add', text: '+ if (overLimit(key)) return tooMany(res);' },
];

type Device = 'desktop' | 'phone';

/** One Coordinator session drawn on a computer and a phone. Both read the same state, so an answer on either settles both. */
function AnywhereDemo() {
  const t = useContext(HomeLanguage);
  const [merged, setMerged] = useState(false);
  const [queued, setQueued] = useState(true);
  const [entries, setEntries] = useState<DemoEntry[]>([]);
  const [diffOpen, setDiffOpen] = useState<Record<Device, boolean>>({ desktop: false, phone: false });
  // The bodies' heights as first drawn, held from the first press on: new messages scroll inside the
  // devices, so the control under a visitor's finger and the page below never move.
  const [heights, setHeights] = useState<Record<Device, number> | null>(null);
  const nextIdRef = useRef(1);
  const deskRef = useRef<HTMLDivElement>(null);
  const phoneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (entries.length === 0) return;
    for (const el of [deskRef.current, phoneRef.current]) {
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [entries]);

  // Once messages have scrolled the card away, a diff would open out of sight: bring it into its device's view.
  useEffect(() => {
    for (const el of [deskRef.current, phoneRef.current]) {
      const diff = el?.querySelector('.home-mdiff');
      if (!el || !diff) continue;
      const view = el.getBoundingClientRect();
      const box = diff.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) el.scrollTop += box.top - view.top - 12;
    }
  }, [diffOpen]);

  const holdHeights = () => {
    if (heights || !deskRef.current || !phoneRef.current) return;
    setHeights({ desktop: deskRef.current.offsetHeight, phone: phoneRef.current.offsetHeight });
  };

  const append = (added: Array<Omit<DemoEntry, 'id'>>) => {
    holdHeights();
    setEntries((prev) => [...prev, ...added.map((entry) => ({ ...entry, id: nextIdRef.current++ }))]);
  };

  const handleMerge = () => {
    setMerged(true);
    setDiffOpen({ desktop: false, phone: false });
    const landed: Omit<DemoEntry, 'id'> = {
      role: 'agent',
      work: t('landed8c4e12aOnMain'),
      body: t('mergedWebhooksAreStillFinishing'),
    };
    if (!queued) {
      append([landed]);
      return;
    }
    // The landing ends the turn, so the message queued for the next one is delivered.
    setQueued(false);
    append([
      landed,
      { role: 'user', body: t('queuedMessage') },
      { role: 'agent', body: t('retryReply') },
    ]);
  };

  const handleSteer = () => {
    setQueued(false);
    append([
      { role: 'user', body: t('queuedMessage') },
      { role: 'agent', work: t('steeredIntoTheRunningTurn'), body: t('steerReply') },
    ]);
  };

  const handleSend = (text: string) => {
    append([
      { role: 'user', body: text },
      {
        role: 'agent',
        work: t('previewSameSessionOnBoth'),
        body: (
          <>
            {t('deviceReply')}{' '}
            <Link className="home-demo-link" to="/login">
              {t('signInToTryOrbit')}
            </Link>
          </>
        ),
      },
    ]);
  };

  const handleReset = () => {
    setMerged(false);
    setQueued(true);
    setEntries([]);
    setDiffOpen({ desktop: false, phone: false });
    setHeights(null);
  };

  const hasInteracted = merged || entries.length > 0;
  const resetButton = (
    <button type="button" className="home-demo-reset" onClick={handleReset}>
      {t('reset')}
    </button>
  );

  const bodyProps = (device: Device) =>
    heights
      ? { className: 'home-mbody home-mbody--held', style: { height: heights[device] } }
      : { className: 'home-mbody' };

  const landingCard = (device: Device) => (
    <RequestCard kind={merged ? t('landed') : t('readyToLand')} settled={merged}>
      {merged ? (
        <p>
          {t('merged')} <code>orbit/billing-v2</code> {t('into')} <code>main</code>.
        </p>
      ) : (
        <>
          <p>
            {t('merge')} <code>orbit/billing-v2</code> {t('into')} <code>main</code>?
          </p>
          {diffOpen[device] && (
            <div className="home-mdiff">
              {LANDING_DIFF.map((line) => (
                <div key={line.text} className={`home-mdiff-${line.kind}`}>
                  {line.text}
                </div>
              ))}
            </div>
          )}
          <div className="home-opts">
            <button type="button" className="home-btn home-btn--pri" onClick={handleMerge}>
              {t('mergeToMain')}
            </button>
            <button
              type="button"
              className="home-btn"
              aria-expanded={diffOpen[device]}
              onClick={() => setDiffOpen((prev) => ({ ...prev, [device]: !prev[device] }))}
            >
              {diffOpen[device] ? t('hideDiff') : t('inspectDiff')}
            </button>
          </div>
        </>
      )}
    </RequestCard>
  );

  return (
    <div className="home-anywhere">
      <div className="home-device-col">
        <div className="home-desktop">
          <div className="home-desktop-bar" aria-hidden="true">
            <span className="home-wdots">
              <i />
              <i />
              <i />
            </span>
            <span className="home-desktop-title">Orbit</span>
            <span className="home-handset-net">{t('macWebLive')}</span>
          </div>
          <div className="home-desktop-split">
            <div className="home-desktop-list">
              <div className="home-mhead">
                <b>{t('billingAPIV2')}</b>
                <span className="home-meta home-mhead-right">{merged ? t('allClear') : t('oneNeedsYou')}</span>
              </div>
              <div className="home-desktop-rows">
                <div className="home-desktop-row home-item--on">
                  <Dot kind={merged ? 'on' : 'wait'} />
                  <div>
                    <b>{t('coordinator')}</b>
                    <span className={merged ? 'home-meta' : 'home-row-right--wait'}>
                      {merged ? t('mergedToMain') : t('mergeQuestion')}
                    </span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="on" />
                  <div>
                    <b>{t('perKeyRateLimits')}</b>
                    <span className="home-meta">{t('confirmedDone')}</span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="run" />
                  <div>
                    <b>{t('webhooksJobQueue')}</b>
                    <span className="home-meta">build-server · Codex</span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="run" />
                  <div>
                    <b>{t('postgres16Suite')}</b>
                    <span className="home-meta">Orbit Cloud · Claude</span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="run" />
                  <div>
                    <b>{t('mobileClientUpdate')}</b>
                    <span className="home-meta">mac-studio · Claude</span>
                  </div>
                </div>
              </div>
              <div className="home-desktop-foot">
                <FolderOutlined />
                <span>{t('drive3ReportsToday')}</span>
              </div>
            </div>
            <div className="home-desktop-detail">
              <div className="home-mhead">
                <b>{t('billingCoordinatorTitle')}</b>
                {hasInteracted ? (
                  resetButton
                ) : (
                  <span className="home-tag home-tag--ok">
                    <Dot kind="on" />
                    {t('checksGreen')}
                  </span>
                )}
              </div>
              <div ref={deskRef} {...bodyProps('desktop')}>
                <div className="home-me home-me--desk">
                  {t('mobileGoal')}
                </div>
                <p className="home-work">{t('desktopCandidate')}</p>
                <p className="home-msay home-msay--top">
                  {t('mergeSummary')} <code>build-server</code>.
                </p>
                <div className="home-mfile">
                  <FolderOutlined />
                  <b>Reports/pg16-run.md</b>
                  <span className="home-row-right">{t('status214214Passed')}</span>
                </div>
                {landingCard('desktop')}
                <DemoTranscript entries={entries} />
              </div>
              <Composer placeholder={t('messageTheCoordinator')} onSend={handleSend} device="desktop" />
            </div>
          </div>
        </div>
        <p className="home-note">
          <b>{t('onYourComputer')}</b> {t('desktopDescription')}
        </p>
      </div>

      <div className="home-device-col home-device-col--phone">
        <div className="home-handset">
          <div className="home-handset-bar" aria-hidden="true">
            <span>9:41</span>
            <span className="home-handset-net">5G</span>
          </div>
          <div className="home-mhead">
            <span className="home-crumb">{t('billingBack')}</span>
            <b>{t('coordinator')}</b>
            {hasInteracted ? (
              resetButton
            ) : (
              <span className="home-tag home-tag--ok">
                <Dot kind="on" />
                {t('synced')}
              </span>
            )}
          </div>
          <div ref={phoneRef} {...bodyProps('phone')}>
            <p className="home-work home-work--top">{t('mobileCandidate')}</p>
            <div className="home-mfile home-mfile--top">
              <FolderOutlined />
              <b>Reports/pg16-run.md</b>
              <span className="home-row-right">214 / 214</span>
            </div>
            {landingCard('phone')}
            <DemoTranscript entries={entries} />
            {queued && (
              <div className="home-mtray">
                <div className="home-mtray-top">
                  <Dot kind="wait" />
                  <span>{t('queuedForNextTurn')}</span>
                  <button type="button" className="home-mtray-act" onClick={handleSteer}>
                    {t('steer')}
                  </button>
                </div>
                <p>{t('queuedMessage')}</p>
              </div>
            )}
          </div>
          <Composer placeholder={t('replyOrShareAScreenshot')} onSend={handleSend} device="phone" />
        </div>
        <p className="home-note">
          <b>{t('onYourPhone')}</b> {t('phoneDescription')}
        </p>
      </div>
    </div>
  );
}

function HomeQr({ value, label }: { value: string; label: string }) {
  const { viewBox, d } = useMemo(() => {
    const qr = encodeQr(value);
    const margin = 4;
    const total = qr.size + margin * 2;
    return { viewBox: `0 0 ${total} ${total}`, d: qrSvgPath(qr, margin) };
  }, [value]);
  return (
    <svg className="home-qr-svg" viewBox={viewBox} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={d} fill="#1f2329" />
    </svg>
  );
}

/**
 * Lazily fetches `/api/clients/latest` on first user intent (hover, focus, or click) so initial load of `/`
 * makes zero network requests while direct download links and phone QR codes resolve before click.
 */
function useLazyClients() {
  const [clients, setClients] = useState<LatestClientsResponse | null>(null);
  const [loaded, setLoaded] = useState(false);
  const inflightRef = useRef<Promise<LatestClientsResponse | null> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const ensureClients = useCallback((): Promise<LatestClientsResponse | null> => {
    if (inflightRef.current) return inflightRef.current;
    const req = fetch('/api/clients/latest', { headers: { accept: 'application/json' } })
      .then((res) => (res.ok ? (res.json() as Promise<LatestClientsResponse>) : null))
      .then((payload) => {
        const valid = payload && payload.ios?.appStoreUrl ? payload : null;
        if (mountedRef.current) {
          if (valid) setClients(valid);
          setLoaded(true);
        }
        return valid;
      })
      .catch(() => {
        if (mountedRef.current) setLoaded(true);
        return null;
      });
    inflightRef.current = req;
    return req;
  }, []);

  return { clients, loaded, ensureClients };
}

function downloadFallbackOrigin(): string {
  if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
    return `${window.location.origin}/download`;
  }
  return 'https://orbitd.io/download';
}

interface HomeCtaProps {
  visitor: VisitorPlatform;
  clients: LatestClientsResponse | null;
  loaded: boolean;
  ensureClients: () => Promise<LatestClientsResponse | null>;
  onDirectDownload: (platform: 'macos' | 'android', event: MouseEvent<HTMLAnchorElement>) => void;
}

function HeroCta({ visitor, clients, loaded, ensureClients, onDirectDownload }: HomeCtaProps) {
  const t = useContext(HomeLanguage);
  const [appsOpen, setAppsOpen] = useState(false);
  const popWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!appsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (popWrapRef.current && !popWrapRef.current.contains(event.target as Node)) {
        setAppsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAppsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [appsOpen]);

  const stable = clients?.stable ?? null;
  const macos = stable?.macos ?? null;
  const android = stable?.android ?? null;
  const iosUrl = clients?.ios?.appStoreUrl ?? IOS_APP_STORE_URL;
  const iosMinOs = clients?.ios?.minOs ?? IOS_MIN_OS;
  const androidQrUrl = android?.url ?? downloadFallbackOrigin();

  const togglePopover = () => {
    void ensureClients();
    setAppsOpen((open) => !open);
  };

  const prefetch = () => {
    void ensureClients();
  };

  if (visitor === 'ios') {
    return (
      <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
        <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
          {t('startOnTheWeb')}
        </Link>
        <a className="home-pill home-pill--lg" href={iosUrl} target="_blank" rel="noopener noreferrer">
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          App Store
        </a>
        <span className="home-cta-also">
          {t('alsoFor')} <Link to="/download">{t('macAndAndroid')}</Link>
        </span>
      </div>
    );
  }

  if (visitor === 'android') {
    return (
      <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
        <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
          {t('startOnTheWeb')}
        </Link>
        <a
          className="home-pill home-pill--lg"
          href={android?.url ?? '/download'}
          onClick={(e) => onDirectDownload('android', e)}
        >
          <AndroidOutlined className="home-cta-mark" />
          {t('downloadAPK')}
        </a>
        <span className="home-cta-also">
          {t('alsoFor')} <Link to="/download">{t('macIPhoneIPad')}</Link>
        </span>
      </div>
    );
  }

  const isMac = visitor === 'macos';
  const popTitle = isMac ? t('getOrbitOnYourPhone') : t('getOrbitOnYourDevices');

  return (
    <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
      <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
        {t('startOnTheWeb')}
      </Link>
      {isMac && (
        <a
          className="home-pill home-pill--lg"
          href={macos?.url ?? '/download'}
          onClick={(e) => onDirectDownload('macos', e)}
        >
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          {t('downloadForMac')}
        </a>
      )}
      <div ref={popWrapRef} className="home-cta-pop-wrap">
        <button
          type="button"
          className={`home-pill home-pill--lg home-pill--muted${appsOpen ? ' home-pill--open' : ''}`}
          aria-expanded={appsOpen}
          aria-haspopup="dialog"
          onClick={togglePopover}
        >
          <QrcodeOutlined className="home-cta-mark" />
          {isMac ? t('iphoneAndroid') : t('mobileMacApps')}
          <DownOutlined className={`home-cta-caret${appsOpen ? ' home-cta-caret--open' : ''}`} />
        </button>

        {appsOpen && (
          <div
            className={`home-pop${isMac ? ' home-pop--end' : ' home-pop--start'}`}
            role="dialog"
            aria-label={popTitle}
          >
            <div className="home-pop-head">
              <b>{popTitle}</b>
              <span>{t('pointCameraToInstall')}</span>
            </div>
            <div className="home-pop-qrs">
              <a className="home-pop-qr" href={iosUrl} target="_blank" rel="noopener noreferrer">
                <HomeQr value={iosUrl} label={t('appStoreQr')} />
                <strong>
                  <AppleMark className="home-pop-plat home-cta-mark--apple" />
                  {t('iphoneIPad')}
                </strong>
                <span>App Store · {iosMinOs}</span>
              </a>
              <a
                className="home-pop-qr"
                href={android?.url ?? '/download'}
                onClick={(e) => {
                  setAppsOpen(false);
                  onDirectDownload('android', e);
                }}
              >
                <HomeQr
                  value={androidQrUrl}
                  label={android ? t('androidQr') : t('downloadsQr')}
                />
                <strong>
                  <AndroidOutlined className="home-pop-plat" />
                  Android
                </strong>
                <span>
                  {!android && loaded ? t('apkOnDownloadPage') : t('signedApk', { os: android?.minOs ?? ANDROID_MIN_OS })}
                </span>
              </a>
            </div>
            {!isMac && (
              <a
                className="home-pop-mac"
                href={macos?.url ?? '/download'}
                onClick={(e) => {
                  setAppsOpen(false);
                  onDirectDownload('macos', e);
                }}
              >
                <AppleMark className="home-pop-mac-icon home-cta-mark--apple" />
                <div>
                  <strong>Orbit for Mac</strong>
                  <span>
                    Apple Silicon · {macos?.minOs ?? MACOS_MIN_OS}
                    {macos?.version ? ` · v${macos.version}` : ''}
                  </span>
                </div>
                <DownloadOutlined className="home-pop-mac-dl" />
              </a>
            )}
            <div className="home-pop-foot">
              <span className="home-pop-ver">
                {stable?.version ? (
                  <>
                    <Dot kind="on" />
                    {t('stableV')}{stable.version}
                  </>
                ) : (
                  t('nativeApps')
                )}
              </span>
              <Link className="home-pop-all" to="/download" onClick={() => setAppsOpen(false)}>
                {t('allDownloadsSHA256')}
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ClosingCta({ visitor, clients, ensureClients, onDirectDownload }: Omit<HomeCtaProps, 'loaded'>) {
  const t = useContext(HomeLanguage);
  const macos = clients?.stable?.macos ?? null;
  const android = clients?.stable?.android ?? null;
  const iosUrl = clients?.ios?.appStoreUrl ?? IOS_APP_STORE_URL;
  const prefetch = () => {
    void ensureClients();
  };

  return (
    <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
      <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
        {t('startOnTheWeb')}
      </Link>
      {visitor === 'macos' ? (
        <a
          className="home-pill home-pill--lg"
          href={macos?.url ?? '/download'}
          onClick={(e) => onDirectDownload('macos', e)}
        >
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          {t('downloadForMac')}
        </a>
      ) : visitor === 'ios' ? (
        <a className="home-pill home-pill--lg" href={iosUrl} target="_blank" rel="noopener noreferrer">
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          App Store
        </a>
      ) : visitor === 'android' ? (
        <a
          className="home-pill home-pill--lg"
          href={android?.url ?? '/download'}
          onClick={(e) => onDirectDownload('android', e)}
        >
          <AndroidOutlined className="home-cta-mark" />
          {t('downloadAPK')}
        </a>
      ) : (
        <Link className="home-pill home-pill--lg" to="/download">
          {t('downloadApps')}
        </Link>
      )}
    </div>
  );
}

type InstallMode = 'unix' | 'windows' | 'agent';

const getInstallModes = (t: HomeTranslator): Record<
  InstallMode,
  {
    label: string;
    prompt: string;
    value: string;
    prose?: boolean;
  }
> => ({
  unix: {
    label: 'macOS & Linux',
    prompt: '$',
    value: runnerInstallCommandUnix(INSTALL_ORIGIN),
  },
  windows: {
    label: 'Windows',
    prompt: 'PS>',
    value: runnerInstallCommandWindows(INSTALL_ORIGIN),
  },
  agent: {
    label: t('askAnAgent'),
    prompt: '✦',
    value: welcomeAgentPrompt(INSTALL_ORIGIN),
    prose: true,
  },
});

function detectInstallMode(): InstallMode {
  if (typeof navigator !== 'undefined' && /\bWindows\b/i.test(navigator.userAgent)) {
    return 'windows';
  }
  return 'unix';
}

function MachineInstallBar() {
  const t = useContext(HomeLanguage);
  const installModes = useMemo(() => getInstallModes(t), [t]);
  const [mode, setMode] = useState<InstallMode>(detectInstallMode);
  const [copied, setCopied] = useState(false);
  const copiedResetRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(copiedResetRef.current), []);

  const active = installModes[mode];

  const handleCopy = () => {
    void copyText(active.value).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(copiedResetRef.current);
      copiedResetRef.current = setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="home-cmdbar">
      <div className="home-cmdbar-tabs" role="group" aria-label={t('machineRegistrationMethod')}>
        {(['unix', 'windows', 'agent'] as const).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            onClick={() => {
              setMode(key);
              clearTimeout(copiedResetRef.current);
              setCopied(false);
            }}
          >
            {installModes[key].label}
          </button>
        ))}
      </div>
      <span className="home-cmdbar-sep" aria-hidden="true" />
      <div className="home-cmdbar-row">
        <div className="home-cmdbar-line">
          <span className="home-cmdbar-prompt" aria-hidden="true">
            {active.prompt}
          </span>
          <code className={`home-cmdbar-code${active.prose ? ' home-cmdbar-code--prose' : ''}`}>{active.value}</code>
        </div>
        <button
          type="button"
          className={`home-cmdbar-copy${copied ? ' home-cmdbar-copy--done' : ''}`}
          aria-label={active.prose ? t('copyAgentSetupPrompt') : t('copyInstall', { platform: active.label })}
          onClick={handleCopy}
        >
          {copied ? <CheckOutlined /> : <CopyOutlined />}
          <span>{copied ? t('copied') : t('copy')}</span>
        </button>
      </div>
    </div>
  );
}

/** Opens a ready-to-send early access request for the Team plan, which has no sign-up yet. */
const teamEarlyAccessMailto = (t: HomeTranslator) => `mailto:jianghailong.rd@gmail.com?subject=${encodeURIComponent(
  t('teamSubject'),
)}&body=${encodeURIComponent(t('teamBody'))}`;

/**
 * Orbit's public front page: what a signed-out visitor sees at the root of a deployment with ORBIT_HOMEPAGE on
 * (App.tsx shows it nowhere else). Everything on it that looks like the product is drawn here from the app's tokens, with made-up data.
 */
export function HomePage({
  currency = typeof window !== 'undefined' && window.location.hostname === 'orbitd.work' ? 'CNY' : 'USD',
}: { currency?: 'USD' | 'CNY' }) {
  const seo = homeSeo(currency);
  return (
    <HomeLanguage.Provider value={homeTranslator(seo.language)}>
      <HomeContent seo={seo} />
    </HomeLanguage.Provider>
  );
}

function HomeContent({ seo }: { seo: ReturnType<typeof homeSeo> }) {
  const t = useContext(HomeLanguage);
  const { language, currency } = seo;
  const scenes = useMemo(() => getScenes(t), [t]);
  const wikiSessions = useMemo(() => getWikiSessions(t), [t]);
  const amount = (micros: bigint) => `${currency === 'CNY' ? '¥' : '$'}${Number(micros) / 1_000_000}`;
  const list = PRICE_LIST[currency];
  const price = {
    zero: amount(0n), trial: amount(list.PRO_FIRST_MONTH), pro: amount(list.PRO), team: amount(list.TEAM), overage: amount(list.CORE_HOUR),
  };
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [scene, setScene] = useState<Scene>('project');
  const SceneView = SCENE_VIEW[scene];
  const sceneIndex = scenes.findIndex((s) => s.id === scene);
  const current = scenes[sceneIndex >= 0 ? sceneIndex : 0]!;

  const visitor = useMemo(
    () =>
      detectVisitorPlatform(
        typeof navigator !== 'undefined' ? navigator.userAgent : '',
        typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0,
      ),
    [],
  );
  const { clients, loaded, ensureClients } = useLazyClients();

  const onDirectDownload = useCallback(
    (platform: 'macos' | 'android', event: MouseEvent<HTMLAnchorElement>) => {
      const readyUrl = clients?.stable?.[platform]?.url;
      if (readyUrl) return;
      event.preventDefault();
      void ensureClients().then((payload) => {
        const url = payload?.stable?.[platform]?.url;
        if (url) {
          window.location.assign(url);
        } else {
          navigate('/download');
        }
      });
    },
    [clients, ensureClients, navigate],
  );

  useEffect(() => {
    const prevLang = document.documentElement.lang;
    document.documentElement.lang = language;
    const prevTitle = document.title;
    document.title = seo.title;

    let descTag = document.head.querySelector('meta[name="description"]');
    const createdDesc = !descTag;
    const prevDesc = descTag?.getAttribute('content') ?? null;
    if (!descTag) {
      descTag = document.createElement('meta');
      descTag.setAttribute('name', 'description');
      document.head.appendChild(descTag);
    }
    descTag.setAttribute('content', seo.description);

    return () => {
      document.documentElement.lang = prevLang;
      document.title = prevTitle;
      if (createdDesc) {
        descTag?.remove();
      } else if (descTag && prevDesc !== null) {
        descTag.setAttribute('content', prevDesc);
      }
    };
  }, [language, seo.title, seo.description]);

  // The page is its own scroller. Once it leaves the top, the bar behind the nav turns frosted.
  const pageRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const onScroll = () => setScrolled(page.scrollTop > 4);
    page.addEventListener('scroll', onScroll, { passive: true });
    return () => page.removeEventListener('scroll', onScroll);
  }, []);

  // On desktop, the hero's window stays put below the nav while the page scrolls through one stretch per scene,
  // starting slightly larger and chrome-free directly under the CTAs and shrinking into the framed stage as the
  // hero copy scrolls off. On narrower screens, CSS disables the sticky travel so the stacked window renders in
  // full without clipping and the tabs switch scenes in place.
  const pinRef = useRef<HTMLDivElement>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const scrollTargetRef = useRef<{ stop: number; top: number; at: number } | null>(null);
  const pinLayoutRef = useRef<(PinSpan & {
    canShrink: boolean;
    maxScale: number;
    lift0: number;
    baseRadius: number;
  }) | null>(null);

  /** Measure where the stage sticks, its travel, and the desktop shrink-to-dock geometry (constant during scroll). */
  const measurePin = () => {
    const page = pageRef.current;
    const pin = pinRef.current;
    const stage = pin?.firstElementChild as HTMLElement | null | undefined;
    if (!page || !pin || !stage) {
      pinLayoutRef.current = null;
      return null;
    }
    const pinTop = pin.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
    const travel = pin.offsetHeight - stage.offsetHeight;
    const stickAt = parseFloat(getComputedStyle(stage).top);
    if (!(travel > 0 && Number.isFinite(stickAt))) {
      pinLayoutRef.current = null;
      return null;
    }
    const start = pinTop - stickAt;
    const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const winW = windowRef.current?.offsetWidth ?? 0;
    const availW = page.clientWidth - 32;
    const canShrink = !prefersReduced && page.clientWidth > 1020 && start > 40 && winW > 0;
    const maxScale = canShrink ? Math.max(1, Math.min(1.06, availW / winW)) : 1;
    const stagePadTop = parseFloat(getComputedStyle(stage).paddingTop) || 0;
    const matEl = stage.querySelector('.home-stage-mat') as HTMLElement | null;
    const matPadTop = matEl ? parseFloat(getComputedStyle(matEl).paddingTop) || 0 : 0;
    const scenesEl = stage.querySelector('.home-scenes') as HTMLElement | null;
    const rawWinMarginTop = windowRef.current ? parseFloat(getComputedStyle(windowRef.current).marginTop) : NaN;
    const winMarginTop = Number.isFinite(rawWinMarginTop) ? rawWinMarginTop : 16;
    const scenesSlot = scenesEl ? scenesEl.offsetHeight + winMarginTop : 0;
    const baseRadius = windowRef.current ? parseFloat(getComputedStyle(windowRef.current).borderTopLeftRadius) || 12 : 12;
    const lift0 = canShrink ? -Math.max(0, stagePadTop + matPadTop + scenesSlot - 12) : 0;
    const viewportHeight = page.clientHeight || page.getBoundingClientRect().height;
    const stageFits = viewportHeight === 0 || stage.offsetHeight < viewportHeight - stickAt - 2;
    const layout = {
      start,
      travel,
      stageHeight: stage.offsetHeight,
      stageFits,
      canShrink: canShrink && maxScale > 1.005,
      maxScale,
      lift0,
      baseRadius,
    };
    pinLayoutRef.current = layout;
    return layout;
  };

  const sceneTop = (span: PinSpan, index: number): number => {
    // On the last scene, land at the end of the sticky travel whenever the stage fits with room below it so
    // the engines strip sits right under the caption instead of a full scene-stretch away on tall viewports.
    if (index === scenes.length - 1 && span.stageFits) {
      return Math.ceil(span.start + span.travel);
    }
    return Math.ceil(span.start + (span.travel * index) / scenes.length) + 1;
  };

  const sceneIndexAt = (span: PinSpan, scrollTop: number): number => {
    const along = (scrollTop - span.start) / span.travel;
    const at = Math.min(Math.max(along, 0), 1) * scenes.length;
    return Math.min(Math.floor(at), scenes.length - 1);
  };

  const resetHeroShrink = (pin: HTMLDivElement) => {
    delete pin.dataset.heroShrink;
    delete pin.dataset.settled;
    delete pin.dataset.chromeHidden;
    pin.style.removeProperty('--home-chrome');
    pin.style.removeProperty('--home-win-scale');
    pin.style.removeProperty('--home-win-lift');
    pin.style.removeProperty('--home-win-radius');
  };

  const followScroll = (remeasure = false, syncScene = true) => {
    const page = pageRef.current;
    const pin = pinRef.current;
    if (!page || !pin) return;
    const span = remeasure || !pinLayoutRef.current ? measurePin() : pinLayoutRef.current;
    if (!span) {
      resetHeroShrink(pin);
      if (windowRef.current) windowRef.current.scrollTop = 0;
      return;
    }

    const target = scrollTargetRef.current;
    if (target && Math.abs(page.scrollTop - target.top) <= 2) {
      scrollTargetRef.current = null;
    }

    if (span.canShrink) {
      const rawSettle = Math.min(Math.max(page.scrollTop / span.start, 0), 1);
      const eased = 1 - Math.pow(1 - rawSettle, 3);
      const scale = 1 + (1 - eased) * (span.maxScale - 1);
      const lift = (1 - eased) * span.lift0;
      const radius = span.baseRadius + (1 - eased) * 4;
      const chrome = Math.min(Math.max((rawSettle - 0.58) / 0.42, 0), 1);
      pin.dataset.heroShrink = 'true';
      pin.dataset.settled = rawSettle >= 0.999 ? 'true' : 'false';
      pin.dataset.chromeHidden = chrome < 0.2 ? 'true' : 'false';
      pin.style.setProperty('--home-chrome', chrome.toFixed(4));
      pin.style.setProperty('--home-win-scale', scale.toFixed(4));
      pin.style.setProperty('--home-win-lift', `${lift.toFixed(2)}px`);
      pin.style.setProperty('--home-win-radius', `${radius.toFixed(2)}px`);
    } else {
      resetHeroShrink(pin);
    }
    const along = (page.scrollTop - span.start) / span.travel;
    const at = Math.min(Math.max(along, 0), 1) * scenes.length;
    const index = Math.min(Math.floor(at), scenes.length - 1);
    if (syncScene) {
      setScene(scenes[index].id);
    }
    const win = windowRef.current;
    if (!win) return;
    // The scene's top holds for the first part of its stretch and its bottom for the last.
    const pan = Math.min(Math.max((at - index - 0.15) / 0.7, 0), 1);
    win.scrollTop = pan * (win.scrollHeight - win.clientHeight);
  };

  /** A tab scrolls the page to the start of its scene's stretch; where there is no stretch, it just shows it. */
  const showScene = (index: number) => {
    const span = measurePin();
    if (!span) return setScene(scenes[index].id);
    const top = sceneTop(span, index);
    scrollTargetRef.current = { stop: index, top, at: performance.now() };
    pageRef.current!.scrollTo({ top });
  };

  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    let frame = 0;
    const schedule = (remeasure: boolean) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => followScroll(remeasure));
    };
    const onScroll = () => schedule(false);
    const onResize = () => schedule(true);
    const clearTarget = () => {
      scrollTargetRef.current = null;
    };
    // One scene stretch is shorter than a browser's Space/PageDown jump (~0.9vh), which otherwise skips
    // straight over a scene. Step one stop at a time across the pinned hero: top -> each scene -> below the pin.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;

      const isSpace = event.key === ' ' || event.code === 'Space';
      const isPageDown = event.key === 'PageDown' && !event.shiftKey;
      const isPageUp = event.key === 'PageUp' && !event.shiftKey;
      const step = (isSpace && !event.shiftKey) || isPageDown ? 1 : (isSpace && event.shiftKey) || isPageUp ? -1 : 0;
      if (step === 0) {
        if (event.key !== 'Shift' && event.key !== 'Control' && event.key !== 'Alt' && event.key !== 'Meta') {
          scrollTargetRef.current = null;
        }
        return;
      }

      const selector = isSpace ? INTERACTIVE_FOR_SPACE : EDITABLE_FOR_PAGE;
      const targetEl = event.target instanceof Element ? event.target : null;
      const activeEl = document.activeElement instanceof Element ? document.activeElement : null;
      if (targetEl?.closest(selector) || activeEl?.closest(selector)) return;

      const span = measurePin();
      if (!span) return;

      const afterPin = span.start + span.travel + span.stageHeight;
      const enterMargin = Math.min(48, span.start / 2);
      const target = scrollTargetRef.current;
      let currentStop: number | null;
      if (target && Math.abs(page.scrollTop - target.top) > 2 && performance.now() - target.at < TARGET_TTL_MS) {
        currentStop = target.stop;
      } else {
        scrollTargetRef.current = null;
        if (page.scrollTop < span.start - enterMargin) {
          currentStop = -1;
        } else if (page.scrollTop <= span.start + span.travel + 4) {
          currentStop = sceneIndexAt(span, page.scrollTop);
        } else if (page.scrollTop <= afterPin + 48) {
          currentStop = scenes.length;
        } else {
          currentStop = null;
        }
      }

      if (currentStop === null) return;
      if (step > 0 && currentStop >= scenes.length) return;
      if (step < 0 && currentStop <= -1) return;

      event.preventDefault();
      if (event.repeat) return;

      const nextStop = currentStop + step;
      const nextTop = nextStop < 0 ? 0 : nextStop >= scenes.length ? afterPin : sceneTop(span, nextStop);
      scrollTargetRef.current = { stop: nextStop, top: nextTop, at: performance.now() };
      if (document.activeElement === document.body || document.activeElement === document.documentElement) {
        page.focus({ preventScroll: true });
      }
      page.scrollTo({ top: nextTop });
    };

    page.addEventListener('scroll', onScroll, { passive: true });
    page.addEventListener('wheel', clearTarget, { passive: true });
    page.addEventListener('touchstart', clearTarget, { passive: true });
    page.addEventListener('pointerdown', clearTarget, { passive: true });
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro?.observe(page);
    return () => {
      cancelAnimationFrame(frame);
      page.removeEventListener('scroll', onScroll);
      page.removeEventListener('wheel', clearTarget);
      page.removeEventListener('touchstart', clearTarget);
      page.removeEventListener('pointerdown', clearTarget);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      ro?.disconnect();
    };
    // followScroll and pinSpan read only refs and the state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Measure before first paint so desktop loads directly into the oversized chrome-free state without flicker.
  useLayoutEffect(() => {
    followScroll(true, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-sync win.scrollTop whenever a new scene mounts without re-triggering scene switches.
  useLayoutEffect(() => {
    followScroll(false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  // Each block of a section rises into place the first time it scrolls into view. Without an observer, or when
  // the reader asked for less motion, nothing is ever hidden.
  const [motion, setMotion] = useState(false);
  useEffect(() => {
    const page = pageRef.current;
    if (!page || typeof IntersectionObserver === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('home-in');
          observer.unobserve(entry.target);
        }
      },
      { root: page, rootMargin: '0px 0px -12% 0px' },
    );
    page.querySelectorAll(':is(.home-sec, .home-close) > *').forEach((el) => observer.observe(el));
    setMotion(true);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!hash) return;
    const id = decodeURIComponent(hash.slice(1));
    if (!id) return;
    document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
  }, [hash]);

  return (
    <div lang={language} ref={pageRef} tabIndex={-1} className={motion ? 'home-page home-page--motion' : 'home-page'}>
      <header className={scrolled ? 'home-bar home-bar--scrolled' : 'home-bar'}>
        <div className="home-wrap">
          <nav className="home-nav" aria-label="Orbit">
            <Link className="home-brand" to="/">
              <OrbitHomeMark />
              Orbit
            </Link>
            <div className="home-nav-links">
              <Link to="/download">{t('download')}</Link>
              <Link to="/help">{t('docs')}</Link>
              <a href="#pricing">{t('pricing')}</a>
            </div>
            <div className="home-nav-right">
              <Link className="home-pill" to="/login">
                {t('signIn')}
              </Link>
              <Link className="home-pill home-pill--solid" to="/login">
                {t('getStarted')}
              </Link>
            </div>
          </nav>
        </div>
      </header>

      <div className="home-wrap">
        <main>
        <section className="home-hero" aria-label={t('overview')}>
          <h1>
            {t('heroTitle')}<wbr />{t('heroAction')}<span>{t('heroEmphasis')}</span>
          </h1>
          <p className="home-sub">
            {t('heroDescription')}
          </p>
          <HeroCta
            visitor={visitor}
            clients={clients}
            loaded={loaded}
            ensureClients={ensureClients}
            onDirectDownload={onDirectDownload}
          />

          <div ref={pinRef} className="home-pin" style={{ '--home-scenes': scenes.length } as CSSProperties}>
            <div className="home-pin-stage">
              <div className="home-stage-mat">
                <div className="home-scenes">
                  <div className="home-stage-meta" aria-hidden="true">
                    <span className="home-wdots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>{t('orbitControlPlane')}</span>
                  </div>
                  <div className="home-seg" role="tablist" aria-label={t('whatThePictureShows')}>
                    {scenes.map((s, i) => (
                      <button
                        key={s.id}
                        type="button"
                        role="tab"
                        aria-selected={s.id === scene}
                        onClick={() => showScene(i)}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <div className="home-stage-step" aria-hidden="true">
                    <span className="home-mono">{`0${sceneIndex + 1} / 0${scenes.length}`}</span>
                    <span>{t('scrollOrSpace')}</span>
                  </div>
                </div>
                <div ref={windowRef} key={scene} className="home-window" role="tabpanel" aria-label={current.label}>
                  <SceneView />
                </div>
                <p className="home-caption">{current.caption}</p>
              </div>
            </div>
          </div>

          <div className="home-engines">
            <p className="home-engines-label">{t('enginesTitle')}</p>
            <ul className="home-engines-list">
              {ALL_ENGINES.map((engine) => (
                <li key={engine} className="home-engine">
                  <div className="home-engine-mark" aria-hidden="true">
                    <EngineTile engine={engine} size={40} />
                  </div>
                  <b>{ENGINE_CLI_NAMES[engine]}</b>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="home-sec" id="machines">
          <h2>
            {t('machinesTitle')}{' '}
            <span>
              {t('machinesIntro')}
            </span>
          </h2>
          <MachineInstallBar />
          <div className="home-two">
            <div className="home-panel">
              <div className="home-panel-head">
                <b>mac-studio</b>
                <span>macOS</span>
                <span className="home-tag home-tag--ok">
                  <Dot kind="on" />
                  {t('approvedOnline')}
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('runnerStarted')}
                <span className="home-row-right">
                  <Chip>{t('outboundOnly')}</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('cliDetected')}
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Cursor CLI</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('browserConfirmed')}
                <span className="home-row-right">
                  <Chip>K7QFM-2XDPA</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('machineReady')}
                <span className="home-row-right">{t('twoSessions')}</span>
              </div>
              <div className="home-panel-foot">
                {t('machineApprovalNote')}
              </div>
            </div>
            <div className="home-panel">
              <div className="home-panel-head">
                <b>{t('machines')}</b>
                <span>{t('status4Online')}</span>
                <span className="home-panel-head-right">{t('addMachineButton')}</span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>build-server</b>
                <span className="home-meta">Linux</span>
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Codex</Chip>
                  <Chip>OpenCode</Chip>{t('fourSessions')}
                </span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>mac-studio</b>
                <span className="home-meta">macOS</span>
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Cursor CLI</Chip>{t('twoSessions')}
                </span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>win-dev</b>
                <span className="home-meta">Windows</span>
                <span className="home-row-right">
                  <Chip>Codex</Chip>
                  {t('idle')}
                </span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>Orbit Cloud</b>
                <span className="home-meta">{t('cloudMachine')}</span>
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Kimi Code</Chip>{t('oneSession')}
                </span>
              </div>
              <div className="home-row">
                <Dot />
                <b>old-laptop</b>
                <span className="home-meta">macOS</span>
                <span className="home-row-right">{t('offlineDescription')}</span>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>{t('nothingListensOnYourMachine')}</b>
              {t('outboundDescription')}
            </p>
            <p>
              <b>{t('loginsTitle')}</b>
              {t('loginsDescription')}
            </p>
            <p>
              <b>{t('accessTitle')}</b>
              {t('accessDescription')}
            </p>
          </div>
        </section>

        <section className="home-sec" id="agents">
          <h2>
            {t('manyAgentsWorkingAtOnce')}{' '}
            <span>{t('agentsIntro')}</span>
          </h2>
          <div className="home-two">
            <div className="home-panel">
              <div className="home-panel-head">
                <b>{t('sessions')}</b>
                <span>{t('status5Running')}</span>
                <span className="home-panel-head-right">{t('on4Machines')}</span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>{t('queueWebhooks')}</b>
                <span className="home-row-right">
                  <Chip>build-server · Codex</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>{t('integrationTestsOnPostgres16')}</b>
                <span className="home-row-right">
                  <Chip>Orbit Cloud · Claude Code</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>{t('buildIosClient')}</b>
                <span className="home-row-right">
                  <Chip>mac-studio · Claude Code</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>{t('fixTheFlakyCheckoutTest')}</b>
                <span className="home-row-right">
                  <Chip>build-server · OpenCode</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>{t('smokeTestTheWindowsInstaller')}</b>
                <span className="home-row-right">
                  <Chip>win-dev · Codex</Chip>
                </span>
              </div>
            </div>
            <div className="home-panel">
              <div className="home-panel-head">
                <b>{t('packageTheMacOSRelease')}</b>
                <span className="home-panel-head-right">build-server · Claude Code</span>
              </div>
              <div className="home-panel-body">
                <p>{t('delegateBuild')}</p>
                <Step tool="delegate">
                  <span className="home-mono">needs: ["os:darwin"]</span> {t('pickedMacStudio')}
                </Step>
                <Step>{t('macResult')}</Step>
                <Step>{t('resultReceived')}</Step>
                <p className="home-say">{t('releaseReply')}</p>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>{t('nineEnginesChosenPerSession')}</b>
              {t('engineOptions')}
            </p>
            <p>
              <b>{t('accountsInAPool')}</b>
              {t('poolDescription')}
            </p>
            <p>
              <b>{t('agentsCallOnEachOther')}</b>
              {t('delegationDescription')}
            </p>
          </div>
        </section>

        <section className="home-sec" id="projects">
          <h2>
            {t('projectsTitle')}{' '}
            <span>
              {t('projectsIntro')}
            </span>
          </h2>
          <div className="home-two">
            <div className="home-panel">
              <div className="home-panel-head">
                <b>{t('apiRateLimits')}</b>
                <span className="home-tag home-tag--ok">
                  <Dot kind="on" />
                  {t('confirmedDone')}
                </span>
              </div>
              <div className="home-row">
                <span className="home-card-label">{t('acceptanceCriteria')}</span>
                <span className="home-card-label">{t('evidenceTitle')}</span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('overLimitCheck')}
                <span className="home-row-right">
                  <Chip>{t('testOutput')}</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('perKeyCheck')}
                <span className="home-row-right">
                  <Chip>{t('testOutput')}</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('limitsDocsCheck')}
                <span className="home-row-right">
                  <Chip>{t('commit4f2a91c')}</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                {t('headersPassed')}
                <span className="home-row-right">
                  <Chip>{t('status214214Passed')}</Chip>
                </span>
              </div>
              <div className="home-panel-foot">
                {t('evidenceVerified')}
              </div>
            </div>
            <div className="home-panel">
              <div className="home-panel-head">
                <b>{t('landing')}</b>
                <span>{t('status3TasksIntoMain')}</span>
                <span className="home-tag home-tag--live">
                  <Dot kind="run" />
                  {t('judging')}
                </span>
              </div>
              <div className="home-stage home-stage--done">
                <span className="home-stage-mark">
                  <i>
                    <CheckOutlined />
                  </i>
                </span>
                <div className="home-stage-text">
                  <b>{t('staging')}</b>
                  <p>{t('stagingDescription')}</p>
                </div>
              </div>
              <div className="home-stage home-stage--done">
                <span className="home-stage-mark">
                  <i>
                    <CheckOutlined />
                  </i>
                </span>
                <div className="home-stage-text">
                  <b>{t('planning')}</b>
                  <p>{t('policyDescription')}</p>
                </div>
              </div>
              <div className="home-stage home-stage--done">
                <span className="home-stage-mark">
                  <i>
                    <CheckOutlined />
                  </i>
                </span>
                <div className="home-stage-text">
                  <b>{t('verifying')}</b>
                  <p>{t('verificationDescription')}</p>
                </div>
              </div>
              <div className="home-stage home-stage--now">
                <span className="home-stage-mark">
                  <i />
                </span>
                <div className="home-stage-text">
                  <b>{t('judging')}</b>
                  <p>{t('verdictDescription')}</p>
                </div>
              </div>
              <div className="home-stage home-stage--next">
                <span className="home-stage-mark">
                  <i />
                </span>
                <div className="home-stage-text">
                  <b>{t('onMain')}</b>
                  <p>{t('landingDescription')}</p>
                </div>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>{t('aGraphNotAList')}</b>
              {t('dependencyDescription')}
            </p>
            <p>
              <b>{t('doneIsShownNotSaid')}</b>
              {t('evidenceDescription')}
            </p>
            <p>
              <b>{t('theRecordOutlivesTheRun')}</b>
              {t('historyDescription')}
            </p>
          </div>
        </section>

        <section className="home-sec" id="wiki">
          <h2>
            {t('wikiTitle')}{' '}
            <span>{t('wikiIntro')}</span>
          </h2>
          <div className="home-wk-flow">
            <div className="home-wk-col">
              <div className="home-wk-label">{t('sessionsDoTheWork')}</div>
              <div className="home-wk-stack">
                {wikiSessions.map((s) => (
                  <div key={s.title} className="home-wk-card home-wk-sess">
                    <EngineTile engine={s.engine} size={26} />
                    <b>{s.title}</b>
                    <small>
                      {s.machine} · {s.verb} <Chip>{s.kind}</Chip>
                    </small>
                  </div>
                ))}
              </div>
            </div>

            <div className="home-wk-arrow" aria-hidden="true">
              <svg className="home-wk-h" viewBox="0 0 92 200" preserveAspectRatio="none">
                <path d="M 4 40 C 46 40, 46 100, 86 100" />
                <path d="M 4 100 L 86 100" />
                <path d="M 4 160 C 46 160, 46 100, 86 100" />
                <path d="M 80 95 L 87 100 L 80 105" />
              </svg>
              <svg className="home-wk-v" viewBox="0 0 40 64">
                <path d="M 20 0 L 20 62" />
                <path d="M 15 56 L 20 63 L 25 56" />
              </svg>
              <span className="home-wk-pill">{t('writtenDownAsTheyGo')}</span>
            </div>

            <div className="home-wk-col">
              <div className="home-wk-label">{t('aWikiThatKeepsItself')}</div>
              <div className="home-wk-stack">
                <div className="home-wk-hub">
                  <div className="home-wk-hub-head">
                    <BookOutlined />
                    <b>{t('wiki')}</b>
                    <span>api-server</span>
                    <small>{t('status12Documents')}</small>
                  </div>
                  <div className="home-wk-dir">
                    <div className="home-wk-ch">
                      <i>1</i>{t('architecture')}
                    </div>
                    <div className="home-wk-pg">
                      <i>1.1</i>
                      <b>{t('requestLifecycle')}</b>
                      <em className="home-wk-ok">
                        <CheckOutlined />
                        {t('checked4db4f9f')}
                      </em>
                    </div>
                    <div className="home-wk-pg home-wk-pg--live">
                      <i>1.2</i>
                      <b>{t('webhookDelivery')}</b>
                      <em>
                        <span className="home-wk-spin" />
                        {t('rewriting3Sessions')}
                      </em>
                    </div>
                    <div className="home-wk-ch">
                      <i>2</i>{t('payments')}
                    </div>
                    <div className="home-wk-pg">
                      <i>2.1</i>
                      <b>{t('checkoutFlow')}</b>
                      <em className="home-wk-ok">
                        <CheckOutlined />
                        {t('checked4db4f9f')}
                      </em>
                    </div>
                    <div className="home-wk-pg home-wk-pg--held">
                      <i>2.2</i>
                      <b>{t('refundRetries')}</b>
                      <em>{t('codeChangedReChecking')}</em>
                    </div>
                    <div className="home-wk-ch">
                      <i>3</i>{t('releases')}
                    </div>
                    <div className="home-wk-pg home-wk-pg--new">
                      <i>3.1</i>
                      <b>{t('windowsInstaller')}</b>
                      <em>{t('newFromWinDev')}</em>
                    </div>
                  </div>
                  <div className="home-wk-self">
                    <div>
                      <span className="home-wk-self-ic" aria-hidden="true">
                        &#8635;
                      </span>
                      <span>
                        <b>{t('maintainsItself')}</b> {t('wikiRewrite')}
                      </span>
                    </div>
                    <div>
                      <span className="home-wk-commits" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span>
                        <b>{t('checksItself')}</b> {t('afterEveryCommitToMain')}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="home-wk-arrow home-wk-arrow--out" aria-hidden="true">
              <svg className="home-wk-h" viewBox="0 0 92 200" preserveAspectRatio="none">
                <path d="M 6 100 L 86 100" />
                <path d="M 80 95 L 87 100 L 80 105" />
              </svg>
              <svg className="home-wk-v" viewBox="0 0 40 64">
                <path d="M 20 0 L 20 62" />
                <path d="M 15 56 L 20 63 L 25 56" />
              </svg>
              <span className="home-wk-pill">{t('intoEveryNewSession')}</span>
            </div>

            <div className="home-wk-col">
              <div className="home-wk-label">{t('theNextOneStartsKnowing')}</div>
              <div className="home-wk-stack">
                <div className="home-wk-card home-wk-next">
                  <div className="home-wk-next-head">
                    <EngineTile engine={AgentProvider.CURSOR} size={26} />
                    <b>{t('addApplePayToCheckout')}</b>
                    <small>Orbit Cloud</small>
                  </div>
                  <div className="home-wk-ctx">
                    <span>{t('startedWith')}</span>
                    <div>
                      <CheckOutlined />
                      {t('resetPaymentMock')}
                    </div>
                    <div>
                      <CheckOutlined />
                      {t('webhooksUseTheJobQueue')}
                    </div>
                  </div>
                </div>
                <div className="home-wk-card home-wk-any">
                  <span>{t('sameWikiFor')}</span>
                  <span className="home-wk-any-tiles" aria-hidden="true">
                    {WIKI_PREVIEW_ENGINES.map((engine) => (
                      <EngineTile key={engine} engine={engine} size={22} />
                    ))}
                  </span>
                  <span>{t('andTheRest')}</span>
                </div>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>{t('nobodyHasToWriteIt')}</b>
              {t('wikiReview')}
            </p>
            <p>
              <b>{t('oneMemoryForEveryEngine')}</b>
              {t('wikiSharing')}
            </p>
            <p>
              <b>{t('wikiFreshness')}</b>
              {t('wikiRecheck')}
            </p>
          </div>
        </section>

        <section className="home-sec" id="cloud">
          <h2>
            Orbit Cloud.{' '}
            <span>
              {t('cloudIntro')}
            </span>
          </h2>
          <div className="home-cloud-stage">
            <div className="home-cloud-left">
              <div className="home-cloud-card">
                <div className="home-panel-head">
                  <b>{t('cloudMachine')}</b>
                  <span className="home-tag home-tag--ok">
                    <Dot kind="on" />
                    {t('awake')}
                  </span>
                </div>
                <div className="home-cloud-body">
                  <div className="home-cloud-kicker">{t('yourCloudDevEnvironment')}</div>
                  <div className="home-cloud-engines" aria-hidden="true">
                    {CLOUD_PREVIEW_ENGINES.map((engine) => (
                      <EngineTile key={engine} engine={engine} size={22} />
                    ))}
                    {CLOUD_MORE_ENGINES > 0 && <span className="home-cloud-more">+{CLOUD_MORE_ENGINES}</span>}
                  </div>
                  <div className="home-cloud-kv">
                    <span>{t('persistentDisk')}</span>
                    <strong>{t('status3ReposSignInsDrive')}</strong>
                  </div>
                  <div className="home-cloud-kv">
                    <span>{t('lifecycle')}</span>
                    <strong>{t('sleepsIdleWakesOnTask')}</strong>
                  </div>
                </div>
              </div>
              <div className="home-cloud-card home-cloud-card--local">
                <div className="home-cloud-local">
                  <div className="home-cloud-local-top">
                    <LaptopOutlined />
                    <b>{t('yourOwnMachines')}</b>
                    <Chip>mac-studio</Chip>
                  </div>
                  <div className="home-cloud-local-sub">{t('localSandboxes')}</div>
                </div>
              </div>
            </div>

            <div className="home-cloud-bridge" aria-hidden="true">
              <svg className="home-cloud-svg--h" viewBox="0 0 148 276" preserveAspectRatio="none">
                <defs>
                  <marker
                    id="home-cloud-arr-claim"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path
                      d="M 1 1 L 7 4 L 1 7"
                      fill="none"
                      stroke="var(--brand)"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </marker>
                  <marker
                    id="home-cloud-arr-return"
                    viewBox="0 0 8 8"
                    refX="1"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path
                      d="M 7 1 L 1 4 L 7 7"
                      fill="none"
                      stroke="var(--success-solid)"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </marker>
                </defs>
                <path
                  d="M 0 68 C 54 68, 92 90, 146 90"
                  fill="none"
                  stroke="var(--brand)"
                  strokeWidth="1.6"
                  markerEnd="url(#home-cloud-arr-claim)"
                />
                <path
                  d="M 0 206 C 54 206, 92 174, 146 174"
                  fill="none"
                  stroke="var(--brand)"
                  strokeWidth="1.6"
                  markerEnd="url(#home-cloud-arr-claim)"
                />
                <path
                  d="M 2 228 C 54 228, 92 222, 148 222"
                  fill="none"
                  stroke="var(--success-solid)"
                  strokeWidth="1.5"
                  strokeDasharray="4 3.5"
                  markerStart="url(#home-cloud-arr-return)"
                />
              </svg>
              <div className="home-cloud-lane">
                <svg className="home-cloud-vstem" viewBox="0 0 12 58" width="12" height="58">
                  <line x1="6" y1="0" x2="6" y2="55" stroke="var(--brand)" strokeWidth="1.6" />
                  <path
                    d="M 2.5 50.5 L 6 56.5 L 9.5 50.5"
                    fill="none"
                    stroke="var(--brand)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="home-cloud-pill home-cloud-pill--claim">
                  <span className="home-cloud-arr-v">↓ </span>{t('claimOnDemand')}
                  <span className="home-cloud-arr-h"> →</span>
                </span>
              </div>
              <div className="home-cloud-lane">
                <svg className="home-cloud-vstem" viewBox="0 0 12 58" width="12" height="58">
                  <line
                    x1="6"
                    y1="3"
                    x2="6"
                    y2="58"
                    stroke="var(--success-solid)"
                    strokeWidth="1.5"
                    strokeDasharray="4 3.5"
                  />
                  <path
                    d="M 2.5 7.5 L 6 1.5 L 9.5 7.5"
                    fill="none"
                    stroke="var(--success-solid)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="home-cloud-pill home-cloud-pill--return">
                  <span className="home-cloud-arr-h">← </span>
                  <span className="home-cloud-arr-v">↑ </span>{t('returnAnyTime')}
                </span>
              </div>
            </div>

            <div className="home-cloud-pool">
              <div className="home-cloud-pool-head">
                <b>{t('elasticSandboxes')}</b>
                <span className="home-tag home-tag--live">
                  <Dot kind="run" />
                  {t('status12CoresActive')}
                </span>
              </div>
              <div className="home-cloud-meter" aria-hidden="true">
                {CLOUD_POOL_SEGMENTS.map((tone, idx) => (
                  <i key={idx} className={`home-cloud-seg home-cloud-seg--${tone}`} />
                ))}
              </div>
              <div className="home-cloud-nodes">
                <div className="home-cloud-sb home-cloud-sb--run">
                  <div className="home-cloud-sb-top">
                    <Dot kind="run" />
                    <b>{t('postgres16IntegrationSuite')}</b>
                    <span className="home-cloud-spec">8 CPU · 32 GB</span>
                  </div>
                  <div className="home-cloud-sb-sub">
                    <Chip>linux · root</Chip>
                    <span>
                      {t('fromCloudMachine')}<span className="home-cloud-sub-extra"> {t('autoReturns')}</span>
                    </span>
                  </div>
                </div>
                <div className="home-cloud-sb home-cloud-sb--run">
                  <div className="home-cloud-sb-top">
                    <Dot kind="run" />
                    <b>{t('smokeTestWindowsInstaller')}</b>
                    <span className="home-cloud-spec">4 CPU · 16 GB</span>
                  </div>
                  <div className="home-cloud-sb-sub">
                    <Chip>windows 11</Chip>
                    <span>
                      {t('fromMac')}<span className="home-cloud-sub-extra"> {t('autoReturns')}</span>
                    </span>
                  </div>
                </div>
                <div className="home-cloud-sb home-cloud-sb--returned">
                  <div className="home-cloud-sb-top">
                    <CheckOutlined />
                    <b>{t('androidReleaseAPK')}</b>
                    <span className="home-cloud-spec home-cloud-spec--returned">{t('status0CPUReturned')}</span>
                  </div>
                  <div className="home-cloud-sb-sub">
                    <Chip>android</Chip>
                    <span>
                      <span className="home-cloud-sub-extra">{t('compute')} </span>{t('freed2mAgo')}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="home-cloud-out" aria-hidden="true">
              <svg className="home-cloud-svg--h" viewBox="0 0 54 276" preserveAspectRatio="none">
                <defs>
                  <marker
                    id="home-cloud-arr-out"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="5.5"
                    markerHeight="5.5"
                    orient="auto"
                  >
                    <path
                      d="M 1 1 L 7 4 L 1 7"
                      fill="none"
                      stroke="var(--text-3)"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </marker>
                </defs>
                <path
                  d="M 0 100 C 24 100, 28 138, 52 138"
                  fill="none"
                  stroke="var(--border)"
                  strokeWidth="1.5"
                  markerEnd="url(#home-cloud-arr-out)"
                />
                <path
                  d="M 0 228 C 24 228, 28 192, 52 192"
                  fill="none"
                  stroke="var(--border)"
                  strokeWidth="1.5"
                  strokeDasharray="3.5 3.5"
                  markerEnd="url(#home-cloud-arr-out)"
                />
              </svg>
              <svg className="home-cloud-vstem" viewBox="0 0 12 48" width="12" height="48">
                <line x1="6" y1="0" x2="6" y2="45" stroke="var(--border)" strokeWidth="1.5" />
                <path
                  d="M 2.5 40.5 L 6 46.5 L 9.5 40.5"
                  fill="none"
                  stroke="var(--text-3)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="home-cloud-pill home-cloud-pill--out">{t('outputsPersistToDrive')}</span>
            </div>

            <div className="home-cloud-drive">
              <div className="home-cloud-card">
                <div className="home-panel-head">
                  <b>{t('drive')}</b>
                  <span className="home-mono">~/Drive</span>
                  <span className="home-panel-head-right">{t('webPhone')}</span>
                </div>
                <div className="home-cloud-files">
                  <div className="home-cloud-file">
                    <span className="home-cloud-ext">MD</span>
                    <div className="home-cloud-file-info">
                      <b>Specs/billing-v2.md</b>
                      <span>{t('fromYourPhone')}</span>
                    </div>
                  </div>
                  <div className="home-cloud-file">
                    <span className="home-cloud-ext home-cloud-ext--report">RPT</span>
                    <div className="home-cloud-file-info">
                      <b>Reports/pg16-run.md</b>
                      <span>{t('fromLinuxSandbox')}</span>
                    </div>
                  </div>
                  <div className="home-cloud-file">
                    <span className="home-cloud-ext home-cloud-ext--bin">APK</span>
                    <div className="home-cloud-file-info">
                      <b>Builds/orbit-0.4.2.apk</b>
                      <span>{t('fromAndroidSandbox')}</span>
                    </div>
                  </div>
                </div>
                <div className="home-cloud-drive-foot">{t('outlivesReturnedSandboxes')}</div>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>{t('cloudMachineTitle')}</b>{t('cloudMachineDescription')}
            </p>
            <p>
              <b>{t('sandboxesElasticComputeOnDemand')}</b>
              {t('sandboxDescription')}
            </p>
            <p>
              <b>{t('driveTitle')}</b>
              {t('driveDescription')}{' '}
              <code>~/Drive</code> {t('driveDescriptionEnd')}
            </p>
          </div>
        </section>

        <section className="home-sec" id="deploys" aria-labelledby="deploys-heading">
          <h2 id="deploys-heading">
            {t('deployTitle')}{' '}
            <span>
              {t('deployIntro')}
            </span>
          </h2>
          <DeploysDemo />
          <div className="home-points">
            <p>
              <b>{t('previewAnyPortInSeconds')}</b>
              {t('previewDescription')}
            </p>
            <p>
              <b>{t('hostingTitle')}</b>
              {t('hostingDescription')}
            </p>
            <p>
              <b>{t('secretsTitle')}</b>
              {t('secretsDescription')}
            </p>
          </div>
        </section>

        <section className="home-sec" id="anywhere" aria-labelledby="anywhere-heading">
          <h2 id="anywhere-heading">
            {t('workFromAnywhere')}{' '}
            <span>
              {t('anywhereIntro')}
            </span>
          </h2>
          <AnywhereDemo />
          <div className="home-points">
            <p>
              <b>{t('oneLiveWorkspaceEveryScreen')}</b>
              {t('syncDescription')}
            </p>
            <p>
              <b>{t('yourLaptopCanStayClosed')}</b>
              {t('remoteDescription')}
            </p>
            <p>
              <b>{t('fullControlInYourPocket')}</b>
              {t('mobileDescription')}
            </p>
          </div>
          <p className="home-aside">
            {t('availablePlatforms')}{' '}
            <Link to="/download">{t('downloadsPage')}</Link>.
          </p>
        </section>

        <section className="home-sec home-sec--band" id="pricing" aria-labelledby="pricing-heading">
          <h2 id="pricing-heading">
            {t('pricingTitle')}{' '}
            <span>
              {t('pricingIntro', price)}
            </span>
          </h2>
          <div className="home-three home-plans">
            <article className="home-panel home-plan">
              <div className="home-plan-top">
                <div className="home-plan-head">
                  <b>{t('free')}</b>
                </div>
                <p className="home-plan-price">
                  <strong>{price.zero}</strong>
                  <span>{t('forever')}</span>
                </p>
                <p className="home-plan-desc">{t('freeDescription')}</p>
              </div>
              <div className="home-plan-rows">
                <div className="home-row">
                  <span className="home-meta">{t('aiModels')}</span>
                  <span className="home-row-right home-row-right--strong">{t('ownLogins', price)}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('yourMachines')}</span>
                  <span className="home-row-right home-row-right--strong">{t('upTo2Registered')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('cloudMachine')}</span>
                  <span className="home-row-right home-row-right--strong">{t('freeMachine')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('sandboxes')}</span>
                  <span className="home-row-right home-row-right--strong">{t('freeHours')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('sandboxCap')}</span>
                  <span className="home-row-right home-row-right--strong">{t('freeSandboxLimit')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Orbit Drive</span>
                  <span className="home-row-right home-row-right--strong">50 GiB</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('pastTheLimit')}</span>
                  <span className="home-row-right home-row-right--strong">{t('cloudPauses', price)}</span>
                </div>
              </div>
              <div className="home-plan-foot">
                <Link className="home-pill" to="/login">
                  {t('startForFree')}
                </Link>
              </div>
            </article>

            <article className="home-panel home-plan home-plan--featured">
              <div className="home-plan-top">
                <div className="home-plan-head">
                  <b>Pro</b>
                  <span className="home-tag home-tag--live">{t('firstMonth', price)}</span>
                </div>
                <p className="home-plan-price">
                  <strong>{price.trial}</strong>
                  <span>{t('renewal', price)}</span>
                </p>
                <p className="home-plan-desc">
                  {t('proDescription')}
                </p>
              </div>
              <div className="home-plan-rows">
                <div className="home-row">
                  <span className="home-meta">{t('aiModels')}</span>
                  <span className="home-row-right home-row-right--strong">{t('ownLogins', price)}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('yourMachines')}</span>
                  <span className="home-row-right home-row-right--strong">{t('unlimited')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('cloudMachine')}</span>
                  <span className="home-row-right home-row-right--strong">{t('proMachine')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('sandboxes')}</span>
                  <span className="home-row-right home-row-right--strong">{t('proHours', price)}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('sandboxCap')}</span>
                  <span className="home-row-right home-row-right--strong">{t('paidSandboxLimit')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Orbit Drive</span>
                  <span className="home-row-right home-row-right--strong">500 GiB</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('pastTheLimit')}</span>
                  <span className="home-row-right home-row-right--strong">{t('pausesOrSpendCap')}</span>
                </div>
              </div>
              <div className="home-plan-foot">
                <Link className="home-pill home-pill--solid" to="/login">
                  {t('tryPro', price)}
                </Link>
              </div>
            </article>

            <article className="home-panel home-plan">
              <div className="home-plan-top">
                <div className="home-plan-head">
                  <b>Team</b>
                  <span className="home-tag">{t('comingSoon')}</span>
                </div>
                <p className="home-plan-price">
                  <strong>{price.team}</strong>
                  <span>{t('seatMonth')}</span>
                </p>
                <p className="home-plan-desc">
                  {t('teamDescription')}
                </p>
              </div>
              <div className="home-plan-rows">
                <div className="home-row">
                  <span className="home-meta">{t('aiModels')}</span>
                  <span className="home-row-right home-row-right--strong">{t('sharedPools', price)}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('yourMachines')}</span>
                  <span className="home-row-right home-row-right--strong">{t('unlimitedSharedFleet')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('cloudMachine')}</span>
                  <span className="home-row-right home-row-right--strong">{t('teamMachine')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('sandboxes')}</span>
                  <span className="home-row-right home-row-right--strong">{t('teamHours', price)}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('sandboxCap')}</span>
                  <span className="home-row-right home-row-right--strong">{t('paidSandboxLimit')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Orbit Drive</span>
                  <span className="home-row-right home-row-right--strong">{t('teamStorage')}</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">{t('pastTheLimit')}</span>
                  <span className="home-row-right home-row-right--strong">{t('pausesOrTeamCap')}</span>
                </div>
              </div>
              <div className="home-plan-foot">
                <a className="home-pill" href={teamEarlyAccessMailto(t)}>
                  {t('requestEarlyAccess')}
                </a>
              </div>
            </article>
          </div>
          <div className="home-points">
            <p>
              <b>{t('zeroMarkupOnAI')}</b>
              {t('markupDescription')}
            </p>
            <p>
              <b>{t('everyFeatureInEveryPlan')}</b>
              {t('featuresDescription')}
            </p>
            <p>
              <b>{t('limitsPauseNeverSurprise')}</b>
              {t('limitDescription')}
            </p>
          </div>
          <p className="home-aside">
            {t('terms', price)}{currency === 'CNY' ? '' : ' '}{t('currencyNote')}{' '}
            <a href={`${currency === 'CNY' ? HOME_ORIGIN : homeSeo('CNY').origin}/#pricing`}>{t('otherCurrencyPrices')}</a>
          </p>
        </section>

        <section className="home-close">
          <h2>{t('startInOrbitCloud')}</h2>
          <p>{t('closingDescription')}</p>
          <ClosingCta
            visitor={visitor}
            clients={clients}
            ensureClients={ensureClients}
            onDirectDownload={onDirectDownload}
          />
        </section>
        </main>

        <footer className="home-footer">
          <span className="home-footer-brand">
            <OrbitHomeMark />
            Orbit
          </span>
          <nav aria-label={t('more')}>
            <Link to="/download">{t('download')}</Link>
            <Link to="/help">{t('docs')}</Link>
            <a href="#pricing">{t('pricing')}</a>
            <Link to="/privacy">{t('privacy')}</Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}
