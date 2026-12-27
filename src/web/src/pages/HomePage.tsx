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
  type LatestClientsResponse,
} from '@orbit/shared';
import {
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
import { HOME_SEO } from '../lib/homeSeo';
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

const INTERACTIVE_FOR_SPACE =
  'button, summary, input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="dialog"]';
const EDITABLE_FOR_PAGE =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"]';
const TARGET_TTL_MS = 1000;

type PinSpan = { start: number; travel: number; stageHeight: number; stageFits: boolean };
type Scene = 'project' | 'machines' | 'cloud' | 'you';

/** The four views the hero's window can show, and the line under each. */
const SCENES: Array<{ id: Scene; label: string; caption: string }> = [
  { id: 'project', label: 'A project', caption: 'One project, three agents, three machines, one question for you.' },
  {
    id: 'cloud',
    label: 'Orbit Cloud',
    caption:
      'A session on your cloud machine claims a 4-core sandbox on demand, runs the suite, writes the report to Drive and returns the compute.',
  },
  { id: 'machines', label: 'Your machines', caption: 'Every machine you register, the sessions on it, and the command that adds the next one.' },
  { id: 'you', label: 'What needs you', caption: 'Six sessions open, three of them waiting on you, each saying what it wants.' },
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
      <div className="home-choices" role="radiogroup" aria-label="Decision options">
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
          <span className="home-tag">Recommended</span>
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
          Send answer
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

function projectDemoReply(input: string, answered: ChoiceOption | null): { work: string; body: ReactNode } {
  const lower = input.toLowerCase();
  const signInCta = (
    <>
      {' '}
      <Link className="home-demo-link" to="/login">
        Start for free in Orbit Cloud →
      </Link>
    </>
  );

  if (/\b(v1|webhook|keep|remove|deprecat)/.test(lower)) {
    return {
      work: 'Preview · routed to build-server',
      body: (
        <>
          {answered
            ? 'Noted—forwarding that constraint to Codex on '
            : 'Use the decision card above to lock in v1 webhooks, or send any extra guidance and Codex on '}
          <code>build-server</code>
          {answered ? ' alongside your webhook decision.' : ' will pick it up once you answer.'}
          {signInCta}
        </>
      ),
    };
  }
  if (/\b(test|postgres|pg|ios|mobile|mac|cloud|docs?)/.test(lower)) {
    return {
      work: 'Preview · checked active sessions',
      body: (
        <>
          The Postgres 16 run is in a 4-core Orbit Cloud sandbox and the iOS suite is running on <code>mac-studio</code>
          —both stream back here without interrupting your other tasks.
          {signInCta}
        </>
      ),
    };
  }
  if (/\b(pause|stop|hold|cancel|wait)/.test(lower)) {
    return {
      work: 'Preview · steering coordinator',
      body: (
        <>
          In a live project, the coordinator would hold the queued tasks and steer running agents without losing their
          branches or checkouts.
          {signInCta}
        </>
      ),
    };
  }
  if (/\b(status|progress|how|eta|done|finish)/.test(lower)) {
    return {
      work: 'Preview · checked 6 tasks',
      body: (
        <>
          Rate limits are done. Webhooks (<code>build-server</code>), Postgres 16 tests (Orbit Cloud) and iOS (
          <code>mac-studio</code>) are running in parallel; docs and the final suite start automatically next.
          {signInCta}
        </>
      ),
    };
  }
  return {
    work: 'Preview · queued for coordinator',
    body: (
      <>
        In a live project, the coordinator would turn that into tasks on the right machines and come back only when a
        decision is yours.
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
        {device !== 'phone' && <span>Auto</span>}
        <span className="home-mono">Claude Code</span>
        <button type="submit" className="home-send" disabled={!canSend} aria-label="Send message">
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
const WIKI_SESSIONS: Array<{ engine: AgentProvider; title: string; machine: string; verb: string; kind: string }> = [
  { engine: AgentProvider.OPENCODE, title: 'Fix the flaky checkout test', machine: 'build-server', verb: 'learned a', kind: 'pitfall' },
  { engine: AgentProvider.CODEX, title: 'Smoke-test the Windows installer', machine: 'win-dev', verb: 'learned a', kind: 'recipe' },
  { engine: AgentProvider.CLAUDE, title: 'Move webhooks to the job queue', machine: 'mac-studio', verb: 'made a', kind: 'decision' },
];
const CLOUD_POOL_SEGMENTS = Array.from({ length: 16 }, (_, i) => (i < 8 ? 'hi' : i < 12 ? 'mid' : 'idle'));

/** Monochrome single-color Orbit mark on the homepage. */
function OrbitHomeMark() {
  return <OrbitMark className="home-logo" />;
}

function Sidebar({ on }: { on: string }) {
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
      {item('Sessions', <MessageOutlined />)}
      {item('Projects', <AppstoreOutlined />)}
      {item('Tasks', <UnorderedListOutlined />)}
      {item('Scheduled', <CalendarOutlined />)}
      {item('Wiki', <BookOutlined />)}
      {item('Drive', <FolderOutlined />)}
      <div className="home-group">Machines</div>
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
const TASKS: Array<{ title: string; state: 'done' | 'run' | 'idle'; left: string; midY: number; detail: ReactNode }> = [
  { title: 'Per-key rate limits on the API', state: 'done', left: '2.2%', midY: 247, detail: 'Done · evidence confirmed' },
  { title: 'Move webhooks to the job queue', state: 'run', left: '35%', midY: 117, detail: <Chip>build-server · Codex</Chip> },
  { title: 'Integration tests on Postgres 16', state: 'run', left: '35%', midY: 247, detail: <Chip>Orbit Cloud · Claude Code</Chip> },
  { title: 'Build and test the iOS client', state: 'run', left: '35%', midY: 377, detail: <Chip>mac-studio · Claude Code</Chip> },
  { title: 'Update the API docs', state: 'idle', left: '67.8%', midY: 182, detail: 'Waits for 1 task' },
  { title: 'Final check: the full suite', state: 'idle', left: '67.8%', midY: 332, detail: 'Waits for 3 tasks' },
];

function ProjectScene() {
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
        work: 'Decision recorded · sent to build-server',
        body:
          selected === 'recommended' ? (
            <>
              Keeping the v1 webhook endpoint for one more release with a deprecation header. Codex on{' '}
              <code>build-server</code> has the update and the docs task will note the sunset window.
            </>
          ) : (
            <>
              Removing the v1 webhook endpoint now. Codex on <code>build-server</code> is updating the routes and tests,
              and the docs task will call out the breaking change.
            </>
          ),
      },
    ]);
  };

  const handleSend = (text: string) => {
    const userId = nextIdRef.current++;
    const replyId = nextIdRef.current++;
    const reply = projectDemoReply(text, answered);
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
      <Sidebar on="Projects" />
      <section className="home-main">
        <div className="home-head">
          <span className="home-crumb">Projects ›</span>
          <b>Billing API v2</b>
          <div className="home-counts">
            <span>
              <Dot kind="on" />1 done
            </span>
            <span>
              <Dot kind="run" />3 running
            </span>
            <span>
              <Dot />2 waiting on others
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
          {TASKS.map((t) => (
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
          <span className="home-foot-label">Running on</span>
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
            win-dev idle
          </span>
        </div>
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>Coordinator</b>
          {hasInteracted ? (
            <button type="button" className="home-demo-reset" onClick={handleReset}>
              Reset
            </button>
          ) : (
            <span className="home-tag home-tag--live">
              <Dot kind="run" />3 agents working
            </span>
          )}
        </div>
        <div ref={threadRef} className="home-thread">
          <div className="home-me">
            Ship v2 of the billing API: rate limits, webhooks on the job queue, tests on Postgres 16, and the iOS client
            updated.
          </div>
          <p className="home-work">Worked for 42s · filed 6 tasks, started 3</p>
          <p>
            Six tasks. Rate limits are done and confirmed. Three are running in parallel on <code>build-server</code>,{' '}
            <code>mac-studio</code> and Orbit Cloud; the docs and the final check start when they finish.
          </p>
          <RequestCard kind={answered ? 'Decision answered' : 'Decision for you'} settled={answered !== null}>
            <p>Webhooks: keep the v1 endpoint for one more release, or remove it now?</p>
            <Choices
              recommended="Keep it for one release"
              other="Remove it now"
              selected={selected}
              answered={answered}
              onSelect={setSelected}
              onSubmit={handleDecisionSubmit}
            />
          </RequestCard>
          <DemoTranscript entries={entries} />
        </div>
        <Composer placeholder="Message the coordinator" onSend={handleSend} />
      </section>
    </>
  );
}

function MachinesScene() {
  const [approved, setApproved] = useState(false);

  return (
    <>
      <Sidebar on="build-server" />
      <section className="home-main">
        <div className="home-head">
          <span className="home-crumb">Machines ›</span>
          <b>build-server</b>
          <div className="home-counts">
            <span>
              <Dot kind="on" />
              Online
            </span>
            <span>Linux</span>
            <span>4 sessions</span>
          </div>
        </div>
        <div className="home-specs">
          <div className="home-spec">
            <span>Host</span>
            <strong>Ubuntu 24.04 · 16 cores</strong>
          </div>
          <div className="home-spec">
            <span>Connection</span>
            <strong>Outbound · runner v0.4.2</strong>
          </div>
          <div className="home-spec">
            <span>Workspaces</span>
            <strong>3 git checkouts ready</strong>
          </div>
          <div className="home-spec">
            <span>Toolchains</span>
            <strong>Docker · Postgres 16 · Go</strong>
          </div>
        </div>
        <div className="home-rows">
          <div className="home-list-group">Active &amp; scheduled sessions</div>
          <div className="home-row">
            <Dot kind="run" />
            <b>Move webhooks to the job queue</b>
            <Chip>Codex</Chip>
            <span className="home-row-sub">billing-api · orbit/webhooks-queue</span>
            <span className="home-row-right">Running · 12 min</span>
          </div>
          <div className="home-row">
            <Dot kind="run" />
            <b>Fix the flaky checkout test</b>
            <Chip>Claude Code</Chip>
            <span className="home-row-sub">billing-api · orbit/fix-checkout</span>
            <span className="home-row-right">Running · 3 min</span>
          </div>
          <div className="home-row">
            <Dot kind="wait" />
            <b>Rotate the staging deploy key</b>
            <Chip>Claude Code</Chip>
            <span className="home-row-sub">infra · awaiting secret</span>
            <span className="home-row-right home-row-right--wait">Key needed</span>
          </div>
          <div className="home-row">
            <Dot />
            <b>Nightly dependency check</b>
            <Chip>OpenCode</Chip>
            <span className="home-row-sub">docs-site · main</span>
            <span className="home-row-right">Scheduled · finished 02:10</span>
          </div>
          <div className="home-list-group">Attached workspaces</div>
          <div className="home-row">
            <FolderOutlined />
            <b>~/src/billing-api</b>
            <Chip>3 worktrees</Chip>
            <span className="home-row-sub">git@github.com:acme/billing-api</span>
            <span className="home-row-right">2 running · clean</span>
          </div>
          <div className="home-row">
            <FolderOutlined />
            <b>~/src/infra</b>
            <Chip>1 worktree</Chip>
            <span className="home-row-sub">staging environment &amp; runners</span>
            <span className="home-row-right">1 waiting on you</span>
          </div>
        </div>
        <div className="home-foot">
          <span className="home-foot-label">Engines on this machine</span>
          <Chip>Claude Code</Chip>
          <Chip>Codex</Chip>
          <Chip>OpenCode</Chip>
          <span>Their sign-ins stay here.</span>
        </div>
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>Add a machine</b>
          {approved && (
            <button type="button" className="home-demo-reset" onClick={() => setApproved(false)}>
              Reset
            </button>
          )}
        </div>
        <div className="home-stack">
          <div className="home-stack-head">Run this on the new Mac or Linux machine</div>
          <div className="home-cmd">{runnerInstallCommandUnix(INSTALL_ORIGIN)}</div>
          <div className="home-stack-head">On Windows, in PowerShell</div>
          <div className="home-cmd">{runnerInstallCommandWindows(INSTALL_ORIGIN)}</div>
          <div className="home-stack-head">Or ask the agent already on it</div>
          <p>Paste a prompt into Claude Code, Codex or Kimi there, and it installs the runner and checks its engines.</p>
          <RequestCard kind={approved ? 'Machine approved' : 'Approve this machine?'} settled={approved}>
            {approved ? (
              <div className="home-choice-done">
                <CheckOutlined />
                <span>
                  <b>mac-mini</b> is approved and online.
                </span>
              </div>
            ) : (
              <>
                <p>
                  <b>mac-mini</b> ran the command and is waiting. Approve only if that was you, just now.
                </p>
                <div className="home-opts">
                  <button type="button" className="home-btn home-btn--pri" onClick={() => setApproved(true)}>
                    Approve
                  </button>
                </div>
                <p className="home-rec">Approving a machine is always your step. An agent cannot do it for you.</p>
              </>
            )}
          </RequestCard>
        </div>
      </section>
    </>
  );
}

function CloudScene() {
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
        work: 'Preview · Orbit Cloud',
        body: (
          <>
            In a live session, Orbit wakes your Cloud Machine, claims a sandbox if needed, and streams every step back
            here.{' '}
            <Link className="home-demo-link" to="/login">
              Try Orbit Cloud →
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
          <span className="home-crumb">Orbit Cloud ›</span>
          <b>Integration tests on Postgres 16</b>
          {entries.length > 0 ? (
            <button type="button" className="home-demo-reset" onClick={() => setEntries([])}>
              Reset
            </button>
          ) : (
            <span className="home-tag home-tag--live">
              <Dot kind="run" />
              Running
            </span>
          )}
        </div>
        <div ref={talkRef} className="home-talk">
          <div className="home-me">Run the integration tests against Postgres 16 and tell me what breaks.</div>
          <p className="home-work">Worked for 6m 12s</p>
          <Step tool="sandbox_create">Claimed a 4-core Linux sandbox (16 GB RAM), ready in 40s</Step>
          <Step>Started Postgres 16 and ran 214 tests: 212 passed, 2 failed</Step>
          <Step tool="drive_put">Reports/pg16-run.md</Step>
          <Step tool="sandbox_stop">Returned the sandbox compute (disk kept 30 days)</Step>
          <p className="home-say">
            Two failures, both in the invoice rounding tests. The report in your Drive has the failing queries and the
            fix I would make. The sandbox is stopped and its compute returned.
          </p>
          <div className="home-talk-artifact">
            <FolderOutlined />
            <b>Reports/pg16-run.md</b>
            <Chip>~/Drive</Chip>
            <span className="home-row-right">212 passed · 2 failed</span>
          </div>
          <DemoTranscript entries={entries} />
        </div>
        <Composer placeholder="Reply" onSend={handleSend} />
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>Orbit Cloud</b>
          <span className="home-tag home-tag--ok">
            <Dot kind="on" />
            Awake
          </span>
        </div>
        <div className="home-stack">
          <div className="home-stack-head">Cloud Machine</div>
          <div className="home-row">
            <span className="home-meta">Environment</span>
            <span className="home-row-right home-row-right--strong">repos, sign-ins &amp; 9 CLIs</span>
          </div>
          <div className="home-row">
            <span className="home-meta">When idle</span>
            <span className="home-row-right home-row-right--strong">sleeps after an hour</span>
          </div>
          <div className="home-row">
            <span className="home-meta">Wakes on</span>
            <span className="home-row-right home-row-right--strong">a message, a task, a schedule</span>
          </div>
          <div className="home-stack-head">Sandboxes</div>
          <div className="home-row">
            <Dot />
            <Chip>linux · 4 cores</Chip>
            <span className="home-row-right">returned · disk kept 30d</span>
          </div>
          <div className="home-row">
            <Dot />
            <Chip>android</Chip>
            <span className="home-row-right">returned after APK check</span>
          </div>
          <div className="home-stack-head">Drive</div>
          <div className="home-row">
            <FolderOutlined />
            <b>Reports</b>
            <span className="home-row-right">pg16-run.md · just now</span>
          </div>
          <div className="home-row">
            <FolderOutlined />
            <b>Specs</b>
            <span className="home-row-right">2 items · today</span>
          </div>
        </div>
      </section>
    </>
  );
}

function YouScene() {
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
        work: 'Task confirmed · unblocked downstream work',
        body: 'Marked done. The coordinator picked up the confirmation and cleared it from what needs you.',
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
        work: 'Preview · routed to session',
        body: (
          <>
            In a live session, your follow-up stays attached to this card so the agent revises before you confirm.{' '}
            <Link className="home-demo-link" to="/login">
              Sign in to try Orbit →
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
      <Sidebar on="Sessions" />
      <section className="home-main">
        <div className="home-head">
          <b>Open sessions</b>
          <div className="home-counts">
            <span>
              <Dot kind="wait" />
              {confirmed ? '2 need you' : '3 need you'}
            </span>
            <span>
              <Dot kind="run" />3 running
            </span>
          </div>
        </div>
        <div className="home-rows">
          <div className="home-list-group">Waiting on you</div>
          <div className="home-row">
            <Dot kind="wait" />
            <b>Billing API v2 · coordinator</b>
            <Chip>Orbit Cloud · Claude Code</Chip>
            <span className="home-row-sub">v1 webhook deprecation choice</span>
            <span className="home-row-right home-row-right--wait">Decision for you</span>
          </div>
          <div className="home-row">
            <Dot kind="wait" />
            <b>Rotate the staging deploy key</b>
            <Chip>build-server · Claude Code</Chip>
            <span className="home-row-sub">staging SSH deploy key</span>
            <span className="home-row-right home-row-right--wait">Key needed</span>
          </div>
          <div className="home-row home-item--on">
            <Dot kind={confirmed ? 'on' : 'wait'} />
            <b>Per-key rate limits on the API</b>
            <Chip>build-server · Codex</Chip>
            <span className="home-row-sub">3 acceptance checks ready</span>
            <span className={confirmed ? 'home-row-right' : 'home-row-right home-row-right--wait'}>
              {confirmed ? 'Confirmed done' : 'Confirm for you'}
            </span>
          </div>
          <div className="home-list-group">Running autonomously</div>
          <div className="home-row">
            <Dot kind="run" />
            <b>Move webhooks to the job queue</b>
            <Chip>build-server · Codex</Chip>
            <span className="home-row-sub">worker retry &amp; dead-letter tests</span>
            <span className="home-row-right">Running</span>
          </div>
          <div className="home-row">
            <Dot kind="run" />
            <b>Integration tests on Postgres 16</b>
            <Chip>Orbit Cloud · Claude Code</Chip>
            <span className="home-row-sub">4-core Linux sandbox · 214 specs</span>
            <span className="home-row-right">Running</span>
          </div>
          <div className="home-row">
            <Dot kind="run" />
            <b>Build and test the iOS client</b>
            <Chip>mac-studio · Claude Code</Chip>
            <span className="home-row-sub">Xcode Simulator · 148 passed</span>
            <span className="home-row-right">Running</span>
          </div>
        </div>
        <div className="home-foot">
          <span>There is no separate inbox. A request waits in the session that asked.</span>
        </div>
      </section>
      <section className="home-chat">
        <div className="home-head">
          <b>Per-key rate limits on the API</b>
          {hasInteracted && (
            <button type="button" className="home-demo-reset" onClick={handleReset}>
              Reset
            </button>
          )}
        </div>
        <div ref={threadRef} className="home-thread">
          <p className="home-work">Worked for 18m · 3 commits</p>
          <p>
            Limits are counted per API key, and a request over the limit gets a <code>429</code>. The tests and the docs
            are in.
          </p>
          <RequestCard kind={confirmed ? 'Confirmed done' : 'Confirm for you'} settled={confirmed}>
            <p>Confirm this task is done?</p>
            <span className="home-card-label">WHAT COUNTS AS DONE</span>
            <ul>
              <li>
                <CheckOutlined />
                Requests over the limit get a 429
              </li>
              <li>
                <CheckOutlined />
                Limits are counted per API key
              </li>
              <li>
                <CheckOutlined />
                The API docs state the limits
              </li>
            </ul>
            {confirmed ? (
              <div className="home-choice-done">
                <CheckOutlined />
                <span>Confirmed done</span>
              </div>
            ) : (
              <div className="home-opts">
                <button type="button" className="home-btn home-btn--pri" onClick={handleConfirm}>
                  Confirm done
                </button>
                <button type="button" className="home-btn" onClick={() => inputRef.current?.focus()}>
                  Chat about this
                </button>
              </div>
            )}
          </RequestCard>
          <DemoTranscript entries={entries} />
        </div>
        <Composer placeholder="Reply" onSend={handleSend} inputRef={inputRef} />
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
        <span className="home-url-open">Open ↗</span>
      </span>
    </div>
  );
}

/** The two ways a sandbox gets an address: a preview you may open to others, and an app that stays up. */
function DeploysDemo() {
  const [access, setAccess] = useState<'asking' | 'public' | 'owner'>('asking');
  const isPublic = access === 'public';

  return (
    <div className="home-two">
      <div className="home-panel">
        <div className="home-panel-head home-deploy-head">
          <b>Preview URL</b>
          <span className="home-deploy-name">billing-ui · Linux sandbox</span>
          {access !== 'asking' && (
            <button type="button" className="home-demo-reset" onClick={() => setAccess('asking')}>
              Reset
            </button>
          )}
          <span className={isPublic ? 'home-tag home-tag--live' : 'home-tag home-tag--ok'}>
            <Dot kind={isPublic ? 'run' : 'on'} />
            {isPublic ? 'Public · 30m' : 'Owner-only'}
          </span>
        </div>
        <div className="home-panel-body home-deploy-body">
          <Step tool="sandbox_expose">Port 5173 live · Vite HMR, WebSocket &amp; SSE</Step>
          <UrlBar host={PREVIEW_HOST} />
          <RequestCard
            kind={access === 'asking' ? 'Make preview public?' : isPublic ? 'Preview is public' : 'Kept owner-only'}
            settled={access !== 'asking'}
          >
            {access === 'asking' ? (
              <>
                <p>
                  Open <code>{PREVIEW_HOST}</code> to anyone with the link for 30 minutes?
                </p>
                <div className="home-opts">
                  <button type="button" className="home-btn home-btn--pri" onClick={() => setAccess('public')}>
                    Allow public (30m)
                  </button>
                  <button type="button" className="home-btn" onClick={() => setAccess('owner')}>
                    Keep owner-only
                  </button>
                </div>
              </>
            ) : (
              <p>
                {isPublic ? 'Anyone with the link can open ' : 'Only you can open '}
                <code>{PREVIEW_HOST}</code>
                {isPublic ? ' for 30 minutes.' : '.'}
              </p>
            )}
            <p className="home-rec">Public links always need your confirmation and expire automatically.</p>
          </RequestCard>
        </div>
        <div className="home-panel-foot">
          Served on a dedicated preview domain — your Orbit login never enters the sandbox
        </div>
      </div>
      <div className="home-panel">
        <div className="home-panel-head home-deploy-head">
          <b>Hosted App</b>
          <span className="home-deploy-name">invoice-webhook</span>
          <span className="home-tag home-tag--ok">
            <Dot kind="on" />
            Healthy
          </span>
        </div>
        <div className="home-panel-body home-deploy-body">
          <UrlBar host={SERVICE_HOST}>
            <Chip>v2 live</Chip>
          </UrlBar>
          <div className="home-deploy-rows">
            <div className="home-row">
              <Dot kind="on" />
              <span className="home-deploy-key">Lifecycle</span>
              <span className="home-row-right home-row-right--strong">Outlives session · auto-restarts</span>
            </div>
            <div className="home-row">
              <Dot kind="run" />
              <span className="home-deploy-key">Secrets</span>
              <Chip>STRIPE_SECRET</Chip>
              <span className="home-row-right">Write-only · in RAM</span>
            </div>
            <div className="home-row">
              <Dot />
              <span className="home-deploy-key">Deploy</span>
              <span className="home-row-right">Recreate cutover · brief 503 Retry-After</span>
            </div>
          </div>
          <div className="home-log">
            <div className="home-log-head">
              <span>service_logs · live tail</span>
              <span>redacted in container</span>
            </div>
            <div className="home-log-line">02:14:21Z APP_BOOT version=v2 port=8080</div>
            <div className="home-log-line">
              02:14:22Z POST /webhook <span className="home-log-ok">200 OK</span> key=<mark>[REDACTED]</mark>
            </div>
          </div>
        </div>
        <div className="home-panel-foot">Creating, deleting, or entering secrets always asks you on a card</div>
      </div>
    </div>
  );
}

const QUEUED_MESSAGE = 'After merge, cap webhook retry backoff at 5m.';

const LANDING_DIFF: Array<{ kind: 'file' | 'del' | 'add'; text: string }> = [
  { kind: 'file', text: 'src/billing/limits.ts' },
  { kind: 'del', text: '- const key = req.ip;' },
  { kind: 'add', text: '+ const key = req.apiKey.id;' },
  { kind: 'add', text: '+ if (overLimit(key)) return tooMany(res);' },
];

type Device = 'desktop' | 'phone';

/** One Coordinator session drawn on a computer and a phone. Both read the same state, so an answer on either settles both. */
function AnywhereDemo() {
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
      work: 'Landed 8c4e12a on main',
      body: 'Merged. Webhooks are still finishing on build-server.',
    };
    if (!queued) {
      append([landed]);
      return;
    }
    // The landing ends the turn, so the message queued for the next one is delivered.
    setQueued(false);
    append([
      landed,
      { role: 'user', body: QUEUED_MESSAGE },
      { role: 'agent', body: 'On it: capping webhook retry backoff at 5m.' },
    ]);
  };

  const handleSteer = () => {
    setQueued(false);
    append([
      { role: 'user', body: QUEUED_MESSAGE },
      { role: 'agent', work: 'Steered into the running turn', body: 'Got it. I will cap the backoff at 5m once this lands.' },
    ]);
  };

  const handleSend = (text: string) => {
    append([
      { role: 'user', body: text },
      {
        role: 'agent',
        work: 'Preview · same session on both screens',
        body: (
          <>
            In a live session, the coordinator would pick this up from whichever device you sent it.{' '}
            <Link className="home-demo-link" to="/login">
              Sign in to try Orbit →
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
      Reset
    </button>
  );

  const bodyProps = (device: Device) =>
    heights
      ? { className: 'home-mbody home-mbody--held', style: { height: heights[device] } }
      : { className: 'home-mbody' };

  const landingCard = (device: Device) => (
    <RequestCard kind={merged ? 'Landed' : 'Ready to land'} settled={merged}>
      {merged ? (
        <p>
          Merged <code>orbit/billing-v2</code> into <code>main</code>.
        </p>
      ) : (
        <>
          <p>
            Merge <code>orbit/billing-v2</code> into <code>main</code>?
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
              Merge to main
            </button>
            <button
              type="button"
              className="home-btn"
              aria-expanded={diffOpen[device]}
              onClick={() => setDiffOpen((prev) => ({ ...prev, [device]: !prev[device] }))}
            >
              {diffOpen[device] ? 'Hide diff' : 'Inspect diff'}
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
            <span className="home-handset-net">Mac &amp; Web · Live</span>
          </div>
          <div className="home-desktop-split">
            <div className="home-desktop-list">
              <div className="home-mhead">
                <b>Billing API v2</b>
                <span className="home-meta home-mhead-right">{merged ? 'All clear' : '1 needs you'}</span>
              </div>
              <div className="home-desktop-rows">
                <div className="home-desktop-row home-item--on">
                  <Dot kind={merged ? 'on' : 'wait'} />
                  <div>
                    <b>Coordinator</b>
                    <span className={merged ? 'home-meta' : 'home-row-right--wait'}>
                      {merged ? 'Merged to main' : 'Merge to main?'}
                    </span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="on" />
                  <div>
                    <b>Per-key rate limits</b>
                    <span className="home-meta">Confirmed done</span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="run" />
                  <div>
                    <b>Webhooks job queue</b>
                    <span className="home-meta">build-server · Codex</span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="run" />
                  <div>
                    <b>Postgres 16 suite</b>
                    <span className="home-meta">Orbit Cloud · Claude</span>
                  </div>
                </div>
                <div className="home-desktop-row">
                  <Dot kind="run" />
                  <div>
                    <b>Mobile client update</b>
                    <span className="home-meta">mac-studio · Claude</span>
                  </div>
                </div>
              </div>
              <div className="home-desktop-foot">
                <FolderOutlined />
                <span>Drive · 3 reports today</span>
              </div>
            </div>
            <div className="home-desktop-detail">
              <div className="home-mhead">
                <b>Billing API v2 · Coordinator</b>
                {hasInteracted ? (
                  resetButton
                ) : (
                  <span className="home-tag home-tag--ok">
                    <Dot kind="on" />
                    Checks green
                  </span>
                )}
              </div>
              <div ref={deskRef} {...bodyProps('desktop')}>
                <div className="home-me home-me--desk">
                  Ship Billing API v2 across build-server, mac-studio and Orbit Cloud, and ask before merging to
                  main.
                </div>
                <p className="home-work">3 machines working · candidate 8c4e12a verified</p>
                <p className="home-msay home-msay--top">
                  Rate limits and the Postgres 16 migration passed policy checks in an Orbit Cloud sandbox. Ready
                  to land while webhooks finish on <code>build-server</code>.
                </p>
                <div className="home-mfile">
                  <FolderOutlined />
                  <b>Reports/pg16-run.md</b>
                  <span className="home-row-right">214 / 214 passed</span>
                </div>
                {landingCard('desktop')}
                <DemoTranscript entries={entries} />
              </div>
              <Composer placeholder="Message the coordinator" onSend={handleSend} device="desktop" />
            </div>
          </div>
        </div>
        <p className="home-note">
          <b>On your computer.</b> Plan projects, inspect diffs and read Drive reports side by side in the native
          Mac app or any desktop browser.
        </p>
      </div>

      <div className="home-device-col home-device-col--phone">
        <div className="home-handset">
          <div className="home-handset-bar" aria-hidden="true">
            <span>9:41</span>
            <span className="home-handset-net">5G</span>
          </div>
          <div className="home-mhead">
            <span className="home-crumb">‹ Billing API v2</span>
            <b>Coordinator</b>
            {hasInteracted ? (
              resetButton
            ) : (
              <span className="home-tag home-tag--ok">
                <Dot kind="on" />
                Synced
              </span>
            )}
          </div>
          <div ref={phoneRef} {...bodyProps('phone')}>
            <p className="home-work home-work--top">3 machines working · candidate 8c4e12a</p>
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
                  <span>Queued for next turn</span>
                  <button type="button" className="home-mtray-act" onClick={handleSteer}>
                    Steer
                  </button>
                </div>
                <p>{QUEUED_MESSAGE}</p>
              </div>
            )}
          </div>
          <Composer placeholder="Reply or share a screenshot" onSend={handleSend} device="phone" />
        </div>
        <p className="home-note">
          <b>On your phone.</b> Open the same live stream away from your desk to answer approvals, share a
          screenshot or steer a running turn.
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
          Start on the web
        </Link>
        <a className="home-pill home-pill--lg" href={iosUrl} target="_blank" rel="noopener noreferrer">
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          App Store
        </a>
        <span className="home-cta-also">
          Also for <Link to="/download">Mac and Android</Link>
        </span>
      </div>
    );
  }

  if (visitor === 'android') {
    return (
      <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
        <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
          Start on the web
        </Link>
        <a
          className="home-pill home-pill--lg"
          href={android?.url ?? '/download'}
          onClick={(e) => onDirectDownload('android', e)}
        >
          <AndroidOutlined className="home-cta-mark" />
          Download APK
        </a>
        <span className="home-cta-also">
          Also for <Link to="/download">Mac, iPhone &amp; iPad</Link>
        </span>
      </div>
    );
  }

  const isMac = visitor === 'macos';
  const popTitle = isMac ? 'Get Orbit on your phone' : 'Get Orbit on your devices';

  return (
    <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
      <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
        Start on the web
      </Link>
      {isMac && (
        <a
          className="home-pill home-pill--lg"
          href={macos?.url ?? '/download'}
          onClick={(e) => onDirectDownload('macos', e)}
        >
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          Download for Mac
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
          {isMac ? 'iPhone & Android' : 'Mobile & Mac apps'}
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
              <span>Point camera to install</span>
            </div>
            <div className="home-pop-qrs">
              <a className="home-pop-qr" href={iosUrl} target="_blank" rel="noopener noreferrer">
                <HomeQr value={iosUrl} label="QR code for Orbit on the Apple App Store" />
                <strong>
                  <AppleMark className="home-pop-plat home-cta-mark--apple" />
                  iPhone &amp; iPad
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
                  label={android ? 'QR code to download Orbit for Android' : 'QR code for Orbit downloads page'}
                />
                <strong>
                  <AndroidOutlined className="home-pop-plat" />
                  Android
                </strong>
                <span>
                  {android ? `Signed APK · ${android.minOs ?? ANDROID_MIN_OS}` : loaded ? 'APK on download page' : `Signed APK · ${ANDROID_MIN_OS}`}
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
                    Stable · v{stable.version}
                  </>
                ) : (
                  'Native apps'
                )}
              </span>
              <Link className="home-pop-all" to="/download" onClick={() => setAppsOpen(false)}>
                All downloads &amp; SHA-256 →
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ClosingCta({ visitor, clients, ensureClients, onDirectDownload }: Omit<HomeCtaProps, 'loaded'>) {
  const macos = clients?.stable?.macos ?? null;
  const android = clients?.stable?.android ?? null;
  const iosUrl = clients?.ios?.appStoreUrl ?? IOS_APP_STORE_URL;
  const prefetch = () => {
    void ensureClients();
  };

  return (
    <div className="home-cta" onPointerEnter={prefetch} onFocus={prefetch}>
      <Link className="home-pill home-pill--solid home-pill--lg" to="/login">
        Start on the web
      </Link>
      {visitor === 'macos' ? (
        <a
          className="home-pill home-pill--lg"
          href={macos?.url ?? '/download'}
          onClick={(e) => onDirectDownload('macos', e)}
        >
          <AppleMark className="home-cta-mark home-cta-mark--apple" />
          Download for Mac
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
          Download APK
        </a>
      ) : (
        <Link className="home-pill home-pill--lg" to="/download">
          Download apps
        </Link>
      )}
    </div>
  );
}

type InstallMode = 'unix' | 'windows' | 'agent';

const INSTALL_MODES: Record<
  InstallMode,
  {
    label: string;
    prompt: string;
    value: string;
    prose?: boolean;
  }
> = {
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
    label: 'Ask an agent',
    prompt: '✦',
    value: welcomeAgentPrompt(INSTALL_ORIGIN),
    prose: true,
  },
};

function detectInstallMode(): InstallMode {
  if (typeof navigator !== 'undefined' && /\bWindows\b/i.test(navigator.userAgent)) {
    return 'windows';
  }
  return 'unix';
}

function MachineInstallBar() {
  const [mode, setMode] = useState<InstallMode>(detectInstallMode);
  const [copied, setCopied] = useState(false);
  const copiedResetRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(copiedResetRef.current), []);

  const active = INSTALL_MODES[mode];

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
      <div className="home-cmdbar-tabs" role="group" aria-label="Machine registration method">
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
            {INSTALL_MODES[key].label}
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
          aria-label={active.prose ? 'Copy agent setup prompt' : `Copy ${active.label} install command`}
          onClick={handleCopy}
        >
          {copied ? <CheckOutlined /> : <CopyOutlined />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
    </div>
  );
}

/** Opens a ready-to-send early access request for the Team plan, which has no sign-up yet. */
const TEAM_EARLY_ACCESS_MAILTO = `mailto:jianghailong.rd@gmail.com?subject=${encodeURIComponent(
  'Orbit Team early access',
)}&body=${encodeURIComponent("Team size:\r\nWhat we'd use Orbit for:\r\n")}`;

/**
 * Orbit's public front page: what a signed-out visitor sees at the root of a deployment with ORBIT_HOMEPAGE on
 * (App.tsx shows it nowhere else). Everything on it that looks like the product is drawn here from the app's tokens, with made-up data.
 */
export function HomePage({
  currency = typeof window !== 'undefined' && window.location.hostname === 'orbitd.work' ? 'CNY' : 'USD',
}: { currency?: 'USD' | 'CNY' }) {
  const price = currency === 'CNY'
    ? { zero: '¥0', trial: '¥1', pro: '¥99', team: '¥149', overage: '¥0.2' }
    : { zero: '$0', trial: '$1', pro: '$15', team: '$20', overage: '$0.04' };
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [scene, setScene] = useState<Scene>('project');
  const SceneView = SCENE_VIEW[scene];
  const sceneIndex = SCENES.findIndex((s) => s.id === scene);
  const current = SCENES[sceneIndex >= 0 ? sceneIndex : 0]!;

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
    const prevTitle = document.title;
    document.title = HOME_SEO.title;

    let descTag = document.head.querySelector('meta[name="description"]');
    const createdDesc = !descTag;
    const prevDesc = descTag?.getAttribute('content') ?? null;
    if (!descTag) {
      descTag = document.createElement('meta');
      descTag.setAttribute('name', 'description');
      document.head.appendChild(descTag);
    }
    descTag.setAttribute('content', HOME_SEO.description);

    return () => {
      document.title = prevTitle;
      if (createdDesc) {
        descTag?.remove();
      } else if (descTag && prevDesc !== null) {
        descTag.setAttribute('content', prevDesc);
      }
    };
  }, []);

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
    if (index === SCENES.length - 1 && span.stageFits) {
      return Math.ceil(span.start + span.travel);
    }
    return Math.ceil(span.start + (span.travel * index) / SCENES.length) + 1;
  };

  const sceneIndexAt = (span: PinSpan, scrollTop: number): number => {
    const along = (scrollTop - span.start) / span.travel;
    const at = Math.min(Math.max(along, 0), 1) * SCENES.length;
    return Math.min(Math.floor(at), SCENES.length - 1);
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
    const at = Math.min(Math.max(along, 0), 1) * SCENES.length;
    const index = Math.min(Math.floor(at), SCENES.length - 1);
    if (syncScene) {
      setScene(SCENES[index].id);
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
    if (!span) return setScene(SCENES[index].id);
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
          currentStop = SCENES.length;
        } else {
          currentStop = null;
        }
      }

      if (currentStop === null) return;
      if (step > 0 && currentStop >= SCENES.length) return;
      if (step < 0 && currentStop <= -1) return;

      event.preventDefault();
      if (event.repeat) return;

      const nextStop = currentStop + step;
      const nextTop = nextStop < 0 ? 0 : nextStop >= SCENES.length ? afterPin : sceneTop(span, nextStop);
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
    <div ref={pageRef} tabIndex={-1} className={motion ? 'home-page home-page--motion' : 'home-page'}>
      <header className={scrolled ? 'home-bar home-bar--scrolled' : 'home-bar'}>
        <div className="home-wrap">
          <nav className="home-nav" aria-label="Orbit">
            <Link className="home-brand" to="/">
              <OrbitHomeMark />
              Orbit
            </Link>
            <div className="home-nav-links">
              <Link to="/download">Download</Link>
              <Link to="/help">Docs</Link>
              <a href="#pricing">Pricing</a>
            </div>
            <div className="home-nav-right">
              <Link className="home-pill" to="/login">
                Sign in
              </Link>
              <Link className="home-pill home-pill--solid" to="/login">
                Get started
              </Link>
            </div>
          </nav>
        </div>
      </header>

      <div className="home-wrap">
        <main>
        <section className="home-hero" aria-label="Overview">
          <h1>
            Distributed machines. Collaborating agents. <span>Complex projects.</span>
          </h1>
          <p className="home-sub">
            Orbit links your machines and its cloud into one control plane—coding agents run project graphs in parallel
            and bring you only the decisions that are yours.
          </p>
          <HeroCta
            visitor={visitor}
            clients={clients}
            loaded={loaded}
            ensureClients={ensureClients}
            onDirectDownload={onDirectDownload}
          />

          <div ref={pinRef} className="home-pin" style={{ '--home-scenes': SCENES.length } as CSSProperties}>
            <div className="home-pin-stage">
              <div className="home-stage-mat">
                <div className="home-scenes">
                  <div className="home-stage-meta" aria-hidden="true">
                    <span className="home-wdots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>Orbit Control Plane</span>
                  </div>
                  <div className="home-seg" role="tablist" aria-label="What the picture shows">
                    {SCENES.map((s, i) => (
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
                    <span className="home-mono">{`0${sceneIndex + 1} / 0${SCENES.length}`}</span>
                    <span>Scroll or Space</span>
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
            <p className="home-engines-label">Runs the agents you already use</p>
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
            Every machine you have.{' '}
            <span>
              Register a Mac, Linux or Windows machine with one command, or let an agent set it up.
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
                  Approved &amp; online
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Runner started as a background service
                <span className="home-row-right">
                  <Chip>outbound only</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Found the coding CLIs already signed in
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Cursor CLI</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Confirmed by you in the browser tab
                <span className="home-row-right">
                  <Chip>K7QFM-2XDPA</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Ready to take sessions and delegated tasks
                <span className="home-row-right">2 sessions</span>
              </div>
              <div className="home-panel-foot">
                Approving a machine is always your step — an agent cannot do it for you
              </div>
            </div>
            <div className="home-panel">
              <div className="home-panel-head">
                <b>Machines</b>
                <span>4 online</span>
                <span className="home-panel-head-right">Add a machine +</span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>build-server</b>
                <span className="home-meta">Linux</span>
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Codex</Chip>
                  <Chip>OpenCode</Chip>4 sessions
                </span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>mac-studio</b>
                <span className="home-meta">macOS</span>
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Cursor CLI</Chip>2 sessions
                </span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>win-dev</b>
                <span className="home-meta">Windows</span>
                <span className="home-row-right">
                  <Chip>Codex</Chip>
                  idle
                </span>
              </div>
              <div className="home-row">
                <Dot kind="on" />
                <b>Orbit Cloud</b>
                <span className="home-meta">Cloud Machine</span>
                <span className="home-row-right">
                  <Chip>Claude Code</Chip>
                  <Chip>Kimi Code</Chip>1 session
                </span>
              </div>
              <div className="home-row">
                <Dot />
                <b>old-laptop</b>
                <span className="home-meta">macOS</span>
                <span className="home-row-right">Offline · its sessions wait for it</span>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>Nothing listens on your machine.</b>
              The runner is a small service that connects out to Orbit. You open no port and forward nothing.
            </p>
            <p>
              <b>Sign-ins stay where they are.</b>
              Each engine keeps its own login on the machine it runs on. The Orbit server runs no agents.
            </p>
            <p>
              <b>Work happens where the access is.</b>
              The repository, the VPN, the Xcode licence: an agent uses what that machine already has.
            </p>
          </div>
        </section>

        <section className="home-sec" id="agents">
          <h2>
            Many agents, working at once.{' '}
            <span>Each session gets its own engine, machine and checkout, so ten of them never step on each other.</span>
          </h2>
          <div className="home-two">
            <div className="home-panel">
              <div className="home-panel-head">
                <b>Sessions</b>
                <span>5 running</span>
                <span className="home-panel-head-right">on 4 machines</span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>Move webhooks to the job queue</b>
                <span className="home-row-right">
                  <Chip>build-server · Codex</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>Integration tests on Postgres 16</b>
                <span className="home-row-right">
                  <Chip>Orbit Cloud · Claude Code</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>Build and test the iOS client</b>
                <span className="home-row-right">
                  <Chip>mac-studio · Claude Code</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>Fix the flaky checkout test</b>
                <span className="home-row-right">
                  <Chip>build-server · OpenCode</Chip>
                </span>
              </div>
              <div className="home-row">
                <Dot kind="run" />
                <b>Smoke-test the Windows installer</b>
                <span className="home-row-right">
                  <Chip>win-dev · Codex</Chip>
                </span>
              </div>
            </div>
            <div className="home-panel">
              <div className="home-panel-head">
                <b>Package the macOS release</b>
                <span className="home-panel-head-right">build-server · Claude Code</span>
              </div>
              <div className="home-panel-body">
                <p>This machine is Linux and has no Xcode, so the build goes to a Mac.</p>
                <Step tool="delegate">
                  <span className="home-mono">needs: ["os:darwin"]</span> picked mac-studio
                </Step>
                <Step>Subagent on mac-studio built the app and ran 148 tests</Step>
                <Step>Result came back to this session</Step>
                <p className="home-say">The Mac build is green. Carrying on with the release notes.</p>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>Nine engines, chosen per session.</b>
              Claude Code, Codex, Cursor CLI and six more, on the subscriptions and API keys you already have.
            </p>
            <p>
              <b>Accounts in a pool.</b>
              Put several subscriptions or keys under one name, and Orbit picks the account for each session.
            </p>
            <p>
              <b>Agents call on each other.</b>
              A session can hand one step to another machine, or ask another session a question and wait for the reply.
            </p>
          </div>
        </section>

        <section className="home-sec" id="projects">
          <h2>
            Give them a project, not a prompt.{' '}
            <span>
              A coordinator splits the goal into a task graph, dispatches the work in order and checks what comes back.
            </span>
          </h2>
          <div className="home-two">
            <div className="home-panel">
              <div className="home-panel-head">
                <b>Per-key rate limits on the API</b>
                <span className="home-tag home-tag--ok">
                  <Dot kind="on" />
                  Confirmed done
                </span>
              </div>
              <div className="home-row">
                <span className="home-card-label">WHAT COUNTS AS DONE</span>
                <span className="home-card-label">WHAT THE AGENT SHOWED</span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Requests over the limit get a 429
                <span className="home-row-right">
                  <Chip>test output</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Limits are counted per API key
                <span className="home-row-right">
                  <Chip>test output</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                The API docs state the limits
                <span className="home-row-right">
                  <Chip>commit 4f2a91c</Chip>
                </span>
              </div>
              <div className="home-row">
                <CheckOutlined />
                Rate-limit headers pass Postgres 16 suite
                <span className="home-row-right">
                  <Chip>214 / 214 passed</Chip>
                </span>
              </div>
              <div className="home-panel-foot">
                Checked by the coordinator, then confirmed by you
              </div>
            </div>
            <div className="home-panel">
              <div className="home-panel-head">
                <b>Landing</b>
                <span>3 tasks into main</span>
                <span className="home-tag home-tag--live">
                  <Dot kind="run" />
                  Judging
                </span>
              </div>
              <div className="home-stage home-stage--done">
                <span className="home-stage-mark">
                  <i>
                    <CheckOutlined />
                  </i>
                </span>
                <div className="home-stage-text">
                  <b>Staging</b>
                  <p>The tasks' commits are put together as one candidate.</p>
                </div>
              </div>
              <div className="home-stage home-stage--done">
                <span className="home-stage-mark">
                  <i>
                    <CheckOutlined />
                  </i>
                </span>
                <div className="home-stage-text">
                  <b>Planning</b>
                  <p>A separate Policy Agent reads your landing policy and picks the checks.</p>
                </div>
              </div>
              <div className="home-stage home-stage--done">
                <span className="home-stage-mark">
                  <i>
                    <CheckOutlined />
                  </i>
                </span>
                <div className="home-stage-text">
                  <b>Verifying</b>
                  <p>The checks run on the candidate itself.</p>
                </div>
              </div>
              <div className="home-stage home-stage--now">
                <span className="home-stage-mark">
                  <i />
                </span>
                <div className="home-stage-text">
                  <b>Judging</b>
                  <p>It signs a verdict on what the checks showed.</p>
                </div>
              </div>
              <div className="home-stage home-stage--next">
                <span className="home-stage-mark">
                  <i />
                </span>
                <div className="home-stage-text">
                  <b>On main</b>
                  <p>Only the tree that was checked lands, by itself or after you say so.</p>
                </div>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>A graph, not a list.</b>
              Tasks carry their dependencies. One starts when the tasks it waits for are done, on the agent it was given.
            </p>
            <p>
              <b>Done is shown, not said.</b>
              An agent attaches what it ran and what came out: commands, output, screenshots, commits.
            </p>
            <p>
              <b>The record outlives the run.</b>
              The plan, the history and every decision live on the server, so the work survives any one session.
            </p>
          </div>
        </section>

        <section className="home-sec" id="wiki">
          <h2>
            Agents that don&rsquo;t start from zero.{' '}
            <span>Every new session starts with what earlier ones learned, on any engine or machine.</span>
          </h2>
          <div className="home-wk-flow">
            <div className="home-wk-col">
              <div className="home-wk-label">Sessions do the work</div>
              <div className="home-wk-stack">
                {WIKI_SESSIONS.map((s) => (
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
              <span className="home-wk-pill">written down as they go</span>
            </div>

            <div className="home-wk-col">
              <div className="home-wk-label">A wiki that keeps itself</div>
              <div className="home-wk-stack">
                <div className="home-wk-hub">
                  <div className="home-wk-hub-head">
                    <BookOutlined />
                    <b>Wiki</b>
                    <span>api-server</span>
                    <small>12 documents</small>
                  </div>
                  <div className="home-wk-dir">
                    <div className="home-wk-ch">
                      <i>1</i>Architecture
                    </div>
                    <div className="home-wk-pg">
                      <i>1.1</i>
                      <b>Request lifecycle</b>
                      <em className="home-wk-ok">
                        <CheckOutlined />
                        Checked · 4db4f9f
                      </em>
                    </div>
                    <div className="home-wk-pg home-wk-pg--live">
                      <i>1.2</i>
                      <b>Webhook delivery</b>
                      <em>
                        <span className="home-wk-spin" />
                        Rewriting · 3 sessions
                      </em>
                    </div>
                    <div className="home-wk-ch">
                      <i>2</i>Payments
                    </div>
                    <div className="home-wk-pg">
                      <i>2.1</i>
                      <b>Checkout flow</b>
                      <em className="home-wk-ok">
                        <CheckOutlined />
                        Checked · 4db4f9f
                      </em>
                    </div>
                    <div className="home-wk-pg home-wk-pg--held">
                      <i>2.2</i>
                      <b>Refund retries</b>
                      <em>Code changed · re-checking</em>
                    </div>
                    <div className="home-wk-ch">
                      <i>3</i>Releases
                    </div>
                    <div className="home-wk-pg home-wk-pg--new">
                      <i>3.1</i>
                      <b>Windows installer</b>
                      <em>New · from win-dev</em>
                    </div>
                  </div>
                  <div className="home-wk-self">
                    <div>
                      <span className="home-wk-self-ic" aria-hidden="true">
                        &#8635;
                      </span>
                      <span>
                        <b>Maintains itself.</b> Finished sessions are read, and the pages they touched are rewritten.
                      </span>
                    </div>
                    <div>
                      <span className="home-wk-commits" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span>
                        <b>Checks itself.</b> After every commit to main. What the code outgrew is held back.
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
              <span className="home-wk-pill">into every new session</span>
            </div>

            <div className="home-wk-col">
              <div className="home-wk-label">The next one starts knowing</div>
              <div className="home-wk-stack">
                <div className="home-wk-card home-wk-next">
                  <div className="home-wk-next-head">
                    <EngineTile engine={AgentProvider.CURSOR} size={26} />
                    <b>Add Apple Pay to checkout</b>
                    <small>Orbit Cloud</small>
                  </div>
                  <div className="home-wk-ctx">
                    <span>Started with</span>
                    <div>
                      <CheckOutlined />
                      Reset the payment mock between tests
                    </div>
                    <div>
                      <CheckOutlined />
                      Webhooks use the job queue
                    </div>
                  </div>
                </div>
                <div className="home-wk-card home-wk-any">
                  <span>Same wiki for</span>
                  <span className="home-wk-any-tiles" aria-hidden="true">
                    {WIKI_PREVIEW_ENGINES.map((engine) => (
                      <EngineTile key={engine} engine={engine} size={22} />
                    ))}
                  </span>
                  <span>and the rest</span>
                </div>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>Nobody has to write it.</b>
              Agents write down what they learn while they work. You review what goes in, or let it apply on its own.
            </p>
            <p>
              <b>One memory for every engine.</b>
              Not a CLAUDE.md here and an AGENTS.md there, drifting apart. Every engine on every machine reads the same
              wiki.
            </p>
            <p>
              <b>It doesn&rsquo;t go stale.</b>
              Entries are tied to the files they describe. When that code changes, agents stop getting the entry until it
              is re-checked.
            </p>
          </div>
        </section>

        <section className="home-sec" id="cloud">
          <h2>
            Orbit Cloud.{' '}
            <span>
              A cloud development environment ready when you sign up, and elastic compute your agents use on demand and
              return at any time.
            </span>
          </h2>
          <div className="home-cloud-stage">
            <div className="home-cloud-left">
              <div className="home-cloud-card">
                <div className="home-panel-head">
                  <b>Cloud Machine</b>
                  <span className="home-tag home-tag--ok">
                    <Dot kind="on" />
                    Awake
                  </span>
                </div>
                <div className="home-cloud-body">
                  <div className="home-cloud-kicker">Your cloud dev environment</div>
                  <div className="home-cloud-engines" aria-hidden="true">
                    {CLOUD_PREVIEW_ENGINES.map((engine) => (
                      <EngineTile key={engine} engine={engine} size={22} />
                    ))}
                    {CLOUD_MORE_ENGINES > 0 && <span className="home-cloud-more">+{CLOUD_MORE_ENGINES}</span>}
                  </div>
                  <div className="home-cloud-kv">
                    <span>Persistent disk</span>
                    <strong>3 repos · sign-ins · ~/Drive</strong>
                  </div>
                  <div className="home-cloud-kv">
                    <span>Lifecycle</span>
                    <strong>Sleeps idle · wakes on task</strong>
                  </div>
                </div>
              </div>
              <div className="home-cloud-card home-cloud-card--local">
                <div className="home-cloud-local">
                  <div className="home-cloud-local-top">
                    <LaptopOutlined />
                    <b>Your own machines</b>
                    <Chip>mac-studio</Chip>
                  </div>
                  <div className="home-cloud-local-sub">Local agents can burst into cloud sandboxes too</div>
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
                  <span className="home-cloud-arr-v">↓ </span>claim on demand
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
                  <span className="home-cloud-arr-v">↑ </span>return any time
                </span>
              </div>
            </div>

            <div className="home-cloud-pool">
              <div className="home-cloud-pool-head">
                <b>Elastic Sandboxes</b>
                <span className="home-tag home-tag--live">
                  <Dot kind="run" />
                  12 cores active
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
                    <b>Postgres 16 integration suite</b>
                    <span className="home-cloud-spec">8 CPU · 32 GB</span>
                  </div>
                  <div className="home-cloud-sb-sub">
                    <Chip>linux · root</Chip>
                    <span>
                      from Cloud Machine<span className="home-cloud-sub-extra"> · auto-returns</span>
                    </span>
                  </div>
                </div>
                <div className="home-cloud-sb home-cloud-sb--run">
                  <div className="home-cloud-sb-top">
                    <Dot kind="run" />
                    <b>Smoke-test Windows installer</b>
                    <span className="home-cloud-spec">4 CPU · 16 GB</span>
                  </div>
                  <div className="home-cloud-sb-sub">
                    <Chip>windows 11</Chip>
                    <span>
                      from mac-studio<span className="home-cloud-sub-extra"> · auto-returns</span>
                    </span>
                  </div>
                </div>
                <div className="home-cloud-sb home-cloud-sb--returned">
                  <div className="home-cloud-sb-top">
                    <CheckOutlined />
                    <b>Android release APK</b>
                    <span className="home-cloud-spec home-cloud-spec--returned">0 CPU · returned</span>
                  </div>
                  <div className="home-cloud-sb-sub">
                    <Chip>android</Chip>
                    <span>
                      <span className="home-cloud-sub-extra">compute </span>freed 2m ago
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
              <span className="home-cloud-pill home-cloud-pill--out">↓ outputs persist to ~/Drive</span>
            </div>

            <div className="home-cloud-drive">
              <div className="home-cloud-card">
                <div className="home-panel-head">
                  <b>Drive</b>
                  <span className="home-mono">~/Drive</span>
                  <span className="home-panel-head-right">Web &amp; Phone</span>
                </div>
                <div className="home-cloud-files">
                  <div className="home-cloud-file">
                    <span className="home-cloud-ext">MD</span>
                    <div className="home-cloud-file-info">
                      <b>Specs/billing-v2.md</b>
                      <span>From your phone</span>
                    </div>
                  </div>
                  <div className="home-cloud-file">
                    <span className="home-cloud-ext home-cloud-ext--report">RPT</span>
                    <div className="home-cloud-file-info">
                      <b>Reports/pg16-run.md</b>
                      <span>From Linux sandbox</span>
                    </div>
                  </div>
                  <div className="home-cloud-file">
                    <span className="home-cloud-ext home-cloud-ext--bin">APK</span>
                    <div className="home-cloud-file-info">
                      <b>Builds/orbit-0.4.2.apk</b>
                      <span>From Android sandbox</span>
                    </div>
                  </div>
                </div>
                <div className="home-cloud-drive-foot">Outlives returned sandboxes</div>
              </div>
            </div>
          </div>
          <div className="home-points">
            <p>
              <b>Cloud Machine: your cloud dev environment.</b>A cloud-based development environment for your agents:
              repositories, tools and sign-ins stay on a persistent volume, sleeping when idle and waking on any
              message, task or schedule, even with your laptop closed.
            </p>
            <p>
              <b>Sandboxes: elastic compute on demand.</b>
              Elastic compute available at any time: agents on the cloud or on your own machines spin up isolated Linux,
              Windows or Android machines for heavy builds, parallel test suites, databases or untrusted code, and
              return them as soon as the job is done. Billed per minute while running, nothing once stopped.
            </p>
            <p>
              <b>Drive: shared files that stay put.</b>
              Drop in specs from the web or your phone and pick up the reports and builds your agents write, mounted at{' '}
              <code>~/Drive</code> on your cloud machine and kept after sandboxes stop.
            </p>
          </div>
        </section>

        <section className="home-sec" id="deploys" aria-labelledby="deploys-heading">
          <h2 id="deploys-heading">
            Live URLs, straight from your agents.{' '}
            <span>
              Preview a running sandbox over HTTPS while you build, or promote it to a hosted app that stays up
              after the session ends.
            </span>
          </h2>
          <DeploysDemo />
          <div className="home-points">
            <p>
              <b>Preview any port in seconds.</b>
              Agents expose a dev server from a running Linux sandbox and hand you an HTTPS URL with WebSocket and SSE.
              Owner-only by default, isolated on its own domain, and public only when you confirm a card.
            </p>
            <p>
              <b>Promote to an app that stays up.</b>
              Turn a working sandbox into a hosted app that keeps running after the session ends, comes back
              automatically if its container dies, and redeploys cleanly in place.
            </p>
            <p>
              <b>Write-only secrets and clear limits.</b>
              Enter API keys and webhook secrets on an owner card—Orbit delivers them in memory only, never writes them
              to the Pod spec or disk, and scrubs them from logs before they leave the container.
            </p>
          </div>
        </section>

        <section className="home-sec" id="anywhere" aria-labelledby="anywhere-heading">
          <h2 id="anywhere-heading">
            Work from anywhere.{' '}
            <span>
              One live workspace on Mac, web and phone—step away from your desk while your machines keep running.
            </span>
          </h2>
          <AnywhereDemo />
          <div className="home-points">
            <p>
              <b>One live workspace, every screen.</b>
              Keep the same session open on your computer and your phone at once. Answer a card on your phone and it
              settles on your desktop immediately.
            </p>
            <p>
              <b>Your laptop can stay closed.</b>
              Agents run on your registered machines and Orbit Cloud, never on the client device. Shut your laptop, step
              out, and every task keeps moving.
            </p>
            <p>
              <b>Full control in your pocket.</b>
              Start sessions, attach photos, switch models, steer a running turn and read Drive reports—not a read-only
              status feed.
            </p>
          </div>
          <p className="home-aside">
            Available in any browser and as native apps for Mac, iPhone, iPad and Android on the{' '}
            <Link to="/download">downloads page</Link>.
          </p>
        </section>

        <section className="home-sec home-sec--band" id="pricing" aria-labelledby="pricing-heading">
          <h2 id="pricing-heading">
            Pay for cloud hardware, not for agents.{' '}
            <span>
              Zero markup on your own AI logins. Start free, or try Pro for {price.trial} your first month.
            </span>
          </h2>
          <div className="home-three home-plans">
            <article className="home-panel home-plan">
              <div className="home-plan-top">
                <div className="home-plan-head">
                  <b>Free</b>
                </div>
                <p className="home-plan-price">
                  <strong>{price.zero}</strong>
                  <span>forever</span>
                </p>
                <p className="home-plan-desc">Start on Orbit Cloud and connect up to two of your own machines.</p>
              </div>
              <div className="home-plan-rows">
                <div className="home-row">
                  <span className="home-meta">AI models</span>
                  <span className="home-row-right home-row-right--strong">Own logins · {price.zero} markup</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Your machines</span>
                  <span className="home-row-right home-row-right--strong">Up to 2 registered</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Cloud Machine</span>
                  <span className="home-row-right home-row-right--strong">2 cores · 4 GiB · 256 GiB disk</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Sandboxes</span>
                  <span className="home-row-right home-row-right--strong">10 core-h / mo</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Sandbox cap</span>
                  <span className="home-row-right home-row-right--strong">Up to 2 cores · kept 7d</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Orbit Drive</span>
                  <span className="home-row-right home-row-right--strong">50 GiB</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Past the limit</span>
                  <span className="home-row-right home-row-right--strong">Cloud pauses · {price.zero}</span>
                </div>
              </div>
              <div className="home-plan-foot">
                <Link className="home-pill" to="/login">
                  Start for free
                </Link>
              </div>
            </article>

            <article className="home-panel home-plan home-plan--featured">
              <div className="home-plan-top">
                <div className="home-plan-head">
                  <b>Pro</b>
                  <span className="home-tag home-tag--live">First month {price.trial}</span>
                </div>
                <p className="home-plan-price">
                  <strong>{price.trial}</strong>
                  <span>first month · then {price.pro} / mo</span>
                </p>
                <p className="home-plan-desc">
                  Unlimited machines, a larger Cloud Machine and serious sandbox headroom.
                </p>
              </div>
              <div className="home-plan-rows">
                <div className="home-row">
                  <span className="home-meta">AI models</span>
                  <span className="home-row-right home-row-right--strong">Own logins · {price.zero} markup</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Your machines</span>
                  <span className="home-row-right home-row-right--strong">Unlimited</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Cloud Machine</span>
                  <span className="home-row-right home-row-right--strong">4 cores · 8 GiB · 512 GiB disk</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Sandboxes</span>
                  <span className="home-row-right home-row-right--strong">100 core-h / mo · then {price.overage}/core-h</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Sandbox cap</span>
                  <span className="home-row-right home-row-right--strong">Up to 16 cores · kept 30d</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Orbit Drive</span>
                  <span className="home-row-right home-row-right--strong">500 GiB</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Past the limit</span>
                  <span className="home-row-right home-row-right--strong">Pauses, or spend cap</span>
                </div>
              </div>
              <div className="home-plan-foot">
                <Link className="home-pill home-pill--solid" to="/login">
                  Try Pro for {price.trial}
                </Link>
              </div>
            </article>

            <article className="home-panel home-plan">
              <div className="home-plan-top">
                <div className="home-plan-head">
                  <b>Team</b>
                  <span className="home-tag">Coming soon</span>
                </div>
                <p className="home-plan-price">
                  <strong>{price.team}</strong>
                  <span>/ seat / month</span>
                </p>
                <p className="home-plan-desc">
                  Shared projects, runners, secrets and approvals, with pooled Orbit Cloud.
                </p>
              </div>
              <div className="home-plan-rows">
                <div className="home-row">
                  <span className="home-meta">AI models</span>
                  <span className="home-row-right home-row-right--strong">Shared pools · {price.zero} markup</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Your machines</span>
                  <span className="home-row-right home-row-right--strong">Unlimited · shared fleet</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Cloud Machine</span>
                  <span className="home-row-right home-row-right--strong">4 cores · 8 GiB · 512 GiB disk / seat</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Sandboxes</span>
                  <span className="home-row-right home-row-right--strong">200 core-h/seat pooled · +{price.overage}/core-h</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Sandbox cap</span>
                  <span className="home-row-right home-row-right--strong">Up to 16 cores · kept 30d</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Orbit Drive</span>
                  <span className="home-row-right home-row-right--strong">1 TiB / seat · shared pool</span>
                </div>
                <div className="home-row">
                  <span className="home-meta">Past the limit</span>
                  <span className="home-row-right home-row-right--strong">Pauses, or team cap</span>
                </div>
              </div>
              <div className="home-plan-foot">
                <a className="home-pill" href={TEAM_EARLY_ACCESS_MAILTO}>
                  Request early access
                </a>
              </div>
            </article>
          </div>
          <div className="home-points">
            <p>
              <b>Zero markup on AI.</b>
              Bring the Claude Code, Codex, Cursor or API keys you already have. Orbit never meters tokens or proxies
              your logins.
            </p>
            <p>
              <b>Every feature in every plan.</b>
              All nine engines, projects, task graphs, landing checks, schedules, wiki, and the Mac, iPhone and Android
              apps are included everywhere.
            </p>
            <p>
              <b>Limits pause, never surprise.</b>
              When cloud hours or Drive fill up, new cloud runs wait for you and existing files stay readable. Overage
              stays off unless you set a spend cap.
            </p>
          </div>
          <p className="home-aside">
            First-month {price.trial} trial applies once per new Pro account and renews at {price.pro} / month unless cancelled. Extra
            sandbox compute on Pro and Team is {price.overage} per core-hour (4 GiB RAM and 8 GiB disk per core, billed per
            minute while running; stopped sandboxes cost {price.zero}), off by default until you set a monthly spend cap.
          </p>
        </section>

        <section className="home-close">
          <h2>Start in Orbit Cloud.</h2>
          <p>Sign up and start your first session with nothing to install. Add your own machines whenever you want.</p>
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
          <nav aria-label="More">
            <Link to="/download">Download</Link>
            <Link to="/help">Docs</Link>
            <a href="#pricing">Pricing</a>
            <Link to="/privacy">Privacy</Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}
