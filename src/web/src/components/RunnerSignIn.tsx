import { CheckCircleFilled, CheckOutlined, CopyOutlined, DesktopOutlined, ExportOutlined, LoadingOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AgentProvider,
  ENGINE_CLI_NAMES,
  KIMI_LOGIN_REGION_V1,
  KIMI_REGIONS,
  LOGIN_CLOUD_BROWSER_V1,
  LOGIN_RUNNER_BROWSER_V1,
  type KimiRegion,
  type LoginEngine,
  type RunnerEngineHealth,
  type RunnerLoginState,
} from '@orbit/shared';
import { api } from '../api';
import { useTeam } from '../lib/accounts';
import { copyText } from '../lib/clipboard';
import { runnersQuery } from '../lib/queries';
import { openRunnerBrowserTab, runnerBrowserQuery } from '../lib/runnerBrowser';
import { isMyMachine, type WhoseMachine } from '../lib/teamMachines';
import { t as englishT, type createTranslator } from '@orbit/shared';
import { type PlainMessageKey } from '@orbit/shared';
import { renderSegments, useLocale } from '../lib/locale';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

export const loginKey = (runnerId: string) => ['runner-login', runnerId] as const;

/** Kimi Code's two sites, in the words Kimi's own sign-in uses: each keeps accounts of its own, so
 *  the user picks the one they signed up on. */
export const KIMI_SITE: Record<KimiRegion, { domain: string; where: PlainMessageKey }> = {
  'mainland-cn': { domain: 'kimi.com', where: 'projects.runnerSignInMainlandChina' },
  global: { domain: 'kimi.ai', where: 'projects.runnerSignInInternational' },
};

/** The site a device-flow page belongs to, read off the URL the CLI printed rather than the site
 *  asked for: it is the page the user is about to sign in on. */
export function kimiSiteOf(url: string | null | undefined): KimiRegion | null {
  try {
    const host = new URL(url ?? '').hostname;
    if (host === 'kimi.ai' || host.endsWith('.kimi.ai')) return 'global';
    if (host === 'kimi.com' || host.endsWith('.kimi.com')) return 'mainland-cn';
  } catch {
    // Not a URL at all: no site to name.
  }
  return null;
}

/** The page a sign-in may open, or null: only ever an https page, whatever the runner reported. Checked
 *  here as well as where the report lands (RunnerApiController.loginResult), at the one place that opens
 *  it. The address comes back as the browser reads it, so what is checked is what is opened. */
export function signInPage(url: string | null | undefined): string | null {
  try {
    const page = new URL(url ?? '');
    return page.protocol === 'https:' ? page.href : null;
  } catch {
    return null;
  }
}

/** The failure of a sign-in whose link this card will not open (`signInPage`). */
export const SIGN_IN_LINK_REFUSED = englishT('projects.runnerSignInLinkRefused');

/** The CLI's own name, as its vendor spells it. Shared with a machine's engine rows (RunnerEngines)
 *  so the same machine never gets two names for the same binary. */
export const ENGINE_NAME: Record<LoginEngine, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  kimi: 'Kimi Code',
  antigravity: 'Antigravity',
  cursor: ENGINE_CLI_NAMES[AgentProvider.CURSOR],
  grok: ENGINE_CLI_NAMES[AgentProvider.GROK],
};

export function GoogleSignInTerms() {
  const { t, segments } = useLocale();
  return <div className="rsi-hint">{renderSegments(segments('projects.runnerSignInGoogleTerms'), { 0: (children) => <a href="https://antigravity.google/terms" target="_blank" rel="noreferrer">{children}</a> })}</div>;
}

/** A sign-in still under way: the card polls while one of these is current, and seeing one is
 *  what makes the outcome that follows this card's own news rather than a leftover (see below). */
export const inFlight = (s: RunnerLoginState['status'] | null | undefined) =>
  s === 'pending' || s === 'awaiting_code' || s === 'awaiting_approval';

/** The slice of GET /runners this card reads back: whether that machine's probe has caught up, and
 *  for Kimi whether it can be told a site and which one its login is on. */
type ProbedRunner = { id: string; engines?: RunnerEngineHealth[] | null; capabilities?: string[] | null; managed?: boolean } & WhoseMachine;

/** Does the runner's own probe now say this engine is signed in? "unknown" is not a yes — the
 *  wait below is bounded precisely because a CLI that won't answer never becomes one. Given an
 *  account of an engine that keeps them, it is that account's own answer: the engine's is Default's,
 *  and says nothing about any other. Given Kimi's site, it is a login on that site — the account's own,
 *  for an account: one moved from the other site was already signed in before, and that yes is the
 *  old login's. */
export function probeReportsSignedIn(
  runners: ProbedRunner[] | undefined,
  runnerId: string,
  engine: LoginEngine,
  account?: string,
  accountName?: string,
  site?: KimiRegion,
): boolean {
  const health = runners
    ?.find((r) => r.id === runnerId)
    ?.engines?.find((e) => e.engine === engine);
  if (account || accountName) {
    const accounts = health?.accounts;
    if (accounts) {
      return accounts.some(
        (a) =>
          a.auth === 'yes' &&
          (account ? a.id === account : a.name?.trim() === accountName?.trim()) &&
          (!site || a.kimiRegion === site),
      );
    }
    // A named account must appear in the account list before this wait can end. Falling back to
    // the engine's auth bit here is wrong for a new account (or a non-Default slot): that bit
    // answers for Default, which may already be signed in while the target is absent from the
    // heartbeat. Default is the one exception because the engine bit is its own answer.
    if (accountName || account !== 'default') return false;
  }
  if (site && health?.kimiRegion !== site) return false;
  return health?.auth === 'yes' && (engine !== 'antigravity' || health.authSource === 'google');
}

/** How often the runner list is re-read while waiting for that probe, and for how long: the
 *  runner re-probes the moment the CLI exits and reports it with a heartbeat of its own, but an
 *  older one only reports on its next heartbeat, so this is a check-in (30s) plus the probe, with
 *  room for one missed heartbeat. */
const PROBE_POLL_MS = 4000;
export const PROBE_WAIT_MS = 90_000;

/** What the parked tab shows until the CLI prints its URL, so it doesn't read as a dead popup. */
const waitingPage = (t: TranslateFn) => `<!doctype html><meta charset="utf-8"><title>${t('projects.runnerSignInTabTitle')}</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;font:14px system-ui,sans-serif;color:#666">
${t('projects.runnerSignInTabWaiting')}</body>`;

/**
 * Sign a runner back in from the browser, without a terminal on that machine.
 *
 * The runner drives the CLI's sign-in on its own box and reports back what the user has to do.
 * The engines get there differently, which is why this renders two shapes:
 *
 *  - claude: the CLI prints a URL whose redirect_uri is Anthropic-hosted, not localhost, so the
 *    user approves it in their own browser and the callback page shows a code to paste back here.
 *    What travels through Orbit is a single-use authorization code, useless without the PKCE
 *    verifier that never leaves the runner process.
 *  - codex/kimi: their device flows print a URL *and* a one-time code to enter on that page; the
 *    CLI then polls for the approval itself, so there is nothing to paste back — we just wait.
 *    (Plain `codex login` can't be relayed at all: it serves its callback on localhost on the
 *    runner; Kimi's ordinary `kimi login` is already a device flow.)
 *
 * Either way the URL is slow to arrive: the runner is told to start signing in on its next
 * heartbeat, half a minute off at worst, and only then does the CLI print anything. By that point
 * a window.open() is long outside the user gesture and gets blocked as a popup — so claude's
 * click parks a tab on a holding page and the poll points it at the URL when it lands. The anchor
 * stays either way: it is the fallback when the browser blocked the tab, or the user closed it,
 * and it is all a device flow gets (see `begin`).
 */
export function RunnerSignIn({
  runnerId,
  engine = 'claude',
  account,
  accountName,
  since,
  hidden,
  onDone,
  onSignedIn,
  onUseApiKey,
  onCancel,
  autoStart,
}: {
  runnerId: string;
  engine?: LoginEngine;
  /** Sign in this account the runner already has — `default` or a slot id — of an engine that
   *  keeps accounts. Absent: the runner's own login, exactly as before accounts. */
  account?: string;
  /** Sign in a NEW account, which the runner adds under this name. The button waits for one: a
   *  blank name would read as no account at all, which is the runner's own login. */
  accountName?: string;
  /** When the failure this card answers happened (ISO 8601). A finished sign-in on this runner,
   *  engine and account started at or after `since` is this failure's recovery — even when it was
   *  completed on Machines & models or before this page remounted. */
  since?: string | null;
  /** Hide the relay controls once the parent card itself draws the signed-in state, while keeping
   *  this component mounted so its probe catch-up poll and viewer cleanup finish. */
  hidden?: boolean;
  onDone?: () => void;
  /** Told once this card reports the sign-in it watched as done, so the row it opened under can say so
   *  before the runner list catches up. */
  onSignedIn?: () => void;
  /** Take the other route out: a key on the account, good for every runner. Offered beside the
   *  sign-in while it is still a choice — once one is under way the other is just noise. */
  onUseApiKey?: () => void;
  /** Close the card. Offered beside the button, while there is no sign-in of its own to cancel. */
  onCancel?: () => void;
  /** Start signing in as the card opens, not on its button: the press that opened it — "+ Account"
   *  — already asked for the sign-in. */
  autoStart?: boolean;
}) {
  const { t, segments } = useLocale();
  const qc = useQueryClient();
  // Kimi signs in on one of two sites. Whether this runner can be told which, and which one its login
  // is on now, are the runner list's to say — read here rather than handed down, so every card that
  // signs Kimi in (an engine row, a session's sign-in card) offers the same choice.
  const kimiRunner = useQuery({
    ...runnersQuery(),
    enabled: engine === 'kimi',
    select: (list) => (list as ProbedRunner[]).find((r) => r.id === runnerId),
  });
  const choosesSite = !!kimiRunner.data?.capabilities?.includes(KIMI_LOGIN_REGION_V1);
  // The site of the login this card signs in again: the account's own, Default's being the engine's.
  // A card adding an account has none yet.
  const kimiHealth = kimiRunner.data?.engines?.find((e) => e.engine === 'kimi');
  const currentSite = accountName !== undefined
    ? undefined
    : account && account !== 'default'
      ? kimiHealth?.accounts?.find((a) => a.id === account)?.kimiRegion
      : kimiHealth?.kimiRegion;
  // Both sites can always be pressed. A runner too old to be told a site signs in where its CLI
  // decides — kimi.com, on an install Orbit made — so kimi.com goes to it unnamed; kimi.ai is named
  // either way, and such a runner is refused it in words that say to update it (RunnerApiController).
  const kimiSiteToName = (region: KimiRegion) => (choosesSite || region === 'global' ? region : undefined);
  const [code, setCode] = useState('');
  // Set once a pasted code is on its way to the runner — see `verifying` below.
  const [sent, setSent] = useState(false);
  // Set once this card has seen a sign-in actually running — see `status` below.
  const [watched, setWatched] = useState(false);
  // Set once this card has started a sign-in itself — see `mine` below.
  const [startedHere, setStartedHere] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  // The one-time code's own copy button reads "Copied" for two seconds after it worked.
  const [copiedCode, setCopiedCode] = useState(false);
  useEffect(() => {
    if (!copiedCode) return;
    const t = setTimeout(() => setCopiedCode(false), 2000);
    return () => clearTimeout(t);
  }, [copiedCode]);
  const adding = accountName !== undefined;
  // On a team's runner a sign-in that names no account goes to one of the member's own, which the server picks.
  const team = useTeam();
  const unnamed = account === undefined || (!!team && account === 'default');
  // The tab parked by the click, waiting for a URL to point at. Cleared once it has one.
  const tab = useRef<Window | null>(null);
  const dropTab = () => {
    tab.current?.close();
    tab.current = null;
  };

  const state = useQuery({
    queryKey: loginKey(runnerId),
    queryFn: () => api<RunnerLoginState>(`/runners/${runnerId}/login`),
    // Only poll while something is actually in flight; idle/terminal states are push-free. The
    // device flow completes without any further input from us, so its wait has to be polled too.
    refetchInterval: (q) => (inFlight(q.state.data?.status) ? 2000 : false),
    // The parked tab takes focus the moment it opens, which backgrounds this one — and a
    // background tab stops polling by default, so the URL we opened it for would never arrive.
    refetchIntervalInBackground: true,
  });

  const put = (next: RunnerLoginState) => qc.setQueryData(loginKey(runnerId), next);

  const start = useMutation({
    mutationFn: (region?: KimiRegion) =>
      api<RunnerLoginState>(`/runners/${runnerId}/login`, {
        method: 'POST',
        // Naming no account is the runner's own login, which is what every card said before
        // accounts — so a card for none still says only which engine. The same goes for Kimi's site.
        body: {
          engine,
          ...(account !== undefined ? { account } : {}),
          ...(adding ? { accountName: accountName.trim() } : {}),
          ...(region ? { region } : {}),
        },
      }),
    onSuccess: put,
    onError: dropTab, // no sign-in is coming; don't strand a blank tab
  });
  const submit = useMutation({
    mutationFn: (c: string) =>
      api<RunnerLoginState>(`/runners/${runnerId}/login/code`, { method: 'POST', body: { code: c } }),
    // A poll already in flight would land after this one and restore the message the submit
    // just cleared, which would end the wait below the moment it started.
    onMutate: () => qc.cancelQueries({ queryKey: loginKey(runnerId) }),
    onSuccess: (next) => {
      setCode('');
      setSent(true);
      put(next);
    },
  });
  const cancel = useMutation({
    mutationFn: () => api<RunnerLoginState>(`/runners/${runnerId}/login`, { method: 'DELETE' }),
    onMutate: dropTab, // giving up before the URL arrived leaves a blank tab behind
    onSuccess: put,
  });

  const begin = (region?: KimiRegion) => {
    // Park a tab now, while the click is still a user gesture, and hand it the URL when the poll
    // brings one back. A browser that blocked it leaves null here and the anchor takes over.
    //
    // Only claude's flow earns that: its page is usable the moment it exists. A device flow's is
    // not — it asks for the one-time code that arrives *with* the URL and is shown on this card,
    // so opening it first strands the user on a code prompt with no code, after half a minute
    // watching a blank tab. Those wait here and open the page from the card instead.
    if (engine === 'claude' || engine === 'antigravity') {
      tab.current = window.open('', '_blank');
      tab.current?.document.write(waitingPage(t));
    }
    setStartedHere(true);
    start.mutate(region);
  };

  // No tab is parked for this one: the press that asked was on another button, and a tab opened from
  // an effect can't count on that press's gesture. The page opens from the card's own link once the
  // URL lands, as a device flow's always does. The ref keeps StrictMode's second mount from starting
  // it twice.
  //
  // It waits for the card's first read of the relay: a panel opened again while this card's own sign-in still waits on
  // its link takes that sign-in up rather than replacing it with a new one, whose link the owner has not seen either.
  const autoStarted = useRef(false);
  const current = state.data;
  useEffect(() => {
    // A card adding an account never takes another sign-in up, so it starts as it opens, without the read.
    if (!autoStart || autoStarted.current || (!adding && state.isPending)) return;
    autoStarted.current = true;
    const ownInFlight =
      !adding
      && !!current
      && inFlight(current.status)
      && (current.engine ?? 'claude') === engine
      && (account === undefined || current.account === account);
    if (ownInFlight) return;
    setStartedHere(true);
    start.mutate();
  }, [autoStart, state.isPending, current, adding, engine, account, start.mutate]);

  const s = state.data;
  // A runner runs one relay at a time. If the one in flight is for the other engine (another card,
  // another tab), this card has nothing to report — show it as idle so pressing it takes over.
  // The same goes for the other accounts of this engine: a card for one says nothing about
  // another's sign-in. A card adding an account owns only the sign-in it started, because until the runner
  // names the slot it added, that sign-in names no account at all.
  const ownAccount = adding
    ? startedHere
    : unnamed
      ? !!team || !s?.account || s.account === 'default'
      : (s?.account ?? 'default') === account;
  const mine = !s?.engine || (s.engine === engine && ownAccount);
  const reported = mine ? (s?.status ?? null) : null;
  const page = signInPage(s?.url);
  // A link this card will not open ends the sign-in here, whatever the row still says: the tab it
  // parked closes and the card says why, as for any other failure.
  const refused = inFlight(reported) && !!s?.url && !page;
  // done/failed stay on the runner until the *next* sign-in starts, so they describe the last
  // attempt rather than whether that machine's credentials are good now. A card raised by a later
  // failure would open on "Signed in — this runner is ready" left over from a sign-in that has
  // since expired or been logged out — the one thing it must never claim while the engine is
  // signed out. So an outcome is only reported if this card watched the sign-in that produced it,
  // or if `since` proves the sign-in started at or after the failure (and the probe agrees or is
  // still inside its catch-up window); an older outcome is history, and the card opens on its button.
  const sinceMs = since ? Date.parse(since) : Number.NaN;
  const loginAtMs = s?.at ? Date.parse(s.at) : Number.NaN;
  const checkSinceProbe = !adding && reported === 'done' && !watched && Number.isFinite(sinceMs) && Number.isFinite(loginAtMs) && loginAtMs >= sinceMs;
  const sinceRunners = useQuery({
    ...runnersQuery(),
    enabled: checkSinceProbe,
  }).data as ProbedRunner[] | undefined;
  const completedSince =
    checkSinceProbe
    && (probeReportsSignedIn(sinceRunners, runnerId, engine, account) || Date.now() - loginAtMs < PROBE_WAIT_MS);
  const status = refused ? 'failed' : watched || completedSince || inFlight(reported) ? reported : null;
  const failure = refused ? t('projects.runnerSignInLinkRefused') : s?.message;
  const err = (start.error ?? submit.error) as Error | undefined;

  useEffect(() => {
    if (inFlight(reported)) setWatched(true);
  }, [reported]);

  // Use the runner's browser (docs/runner-browser-engine-sign-in-design.md): offered while a link waits, on the
  // account's own Orbit Cloud runner when its browser is on (the browser's state answers) and the runner can open a
  // sign-in there. Its tab opens on the press, in control, and the runner opens the link in it. On any other runner
  // (§9), the same with the account's Orbit Cloud browser, when the Orbit Cloud runner can sign another runner in.
  const linkWaiting = (status === 'awaiting_code' || status === 'awaiting_approval') && !!page;
  const browserRunnerId = useQuery({
    ...runnersQuery(),
    enabled: linkWaiting,
    select: (list): string | null => {
      const runners = list as ProbedRunner[];
      const here = runners.find((r) => r.id === runnerId);
      if (here?.capabilities?.includes(LOGIN_RUNNER_BROWSER_V1) && isMyMachine(here)) return runnerId;
      const cloud = runners.find((r) => r.managed && r.id !== runnerId && isMyMachine(r));
      return cloud?.capabilities?.includes(LOGIN_CLOUD_BROWSER_V1) ? cloud.id : null;
    },
  }).data ?? null;
  const viaCloud = browserRunnerId !== null && browserRunnerId !== runnerId;
  const browserName = viaCloud ? t('projects.runnerSignInCloudBrowserName') : t('projects.runnerSignInRunnerBrowserName');
  const runnerBrowser = useQuery({ ...runnerBrowserQuery(browserRunnerId ?? runnerId), enabled: linkWaiting && !!browserRunnerId });
  const canUseRunnerBrowser = linkWaiting && !!browserRunnerId && !!runnerBrowser.data;
  const runnerBrowserSignIn = useMutation({
    mutationFn: () => api<RunnerLoginState>(`/runners/${runnerId}/browser/sign-in`, { method: 'POST' }),
    onSuccess: put,
  });
  // The viewer tab this card opened for the sign-in, closed again once the card says Signed in: its page has nothing
  // left to show (the runner closes the sign-in's own tab too). Only one this card opened can be closed from here.
  const viewer = useRef<Window | null>(null);
  const showRunnerBrowser = () => {
    viewer.current = openRunnerBrowserTab(browserRunnerId ?? runnerId, true) ?? viewer.current;
  };
  const pressRunnerBrowser = () => {
    showRunnerBrowser();
    runnerBrowserSignIn.mutate();
  };
  // Claude Code's and Antigravity's codes come back from the runner's browser by themselves, so the paste field steps
  // aside once the page is open there, a press away for when it does not.
  const [pasteInstead, setPasteInstead] = useState(false);
  const codeFromBrowser =
    (engine === 'claude' || engine === 'antigravity') && s?.browser === 'opened' && !s?.message && !pasteInstead;
  // Option A of the sign-in card (owner, 2026-11-23): where the runner's browser is offered, the card asks where to sign
  // in and puts both ways in one row, this browser the main one; the line under the row says what the runner's way
  // means, and a divider keeps that choice apart from the paste.
  const runnerBrowserGoing = s?.browser === 'requested' || s?.browser === 'opened';
  const offersRunnerBrowser = canUseRunnerBrowser && !runnerBrowserGoing;
  const runnerBrowserButton = (
    <button className="rsi-open-alt" onClick={pressRunnerBrowser} disabled={runnerBrowserSignIn.isPending} type="button">
      <DesktopOutlined /> {viaCloud ? t('projects.runnerSignInInCloudBrowser') : t('projects.runnerSignInInRunnerBrowser')}
    </button>
  );
  const runnerBrowserNote = (copyLink?: ReactNode) => (
    <div className="rsi-runner-browser">
      {s?.browser === 'failed' && (
        <div className="rsi-warn">{t('projects.runnerSignInBrowserFailed', { browser: browserName })}</div>
      )}
      {runnerBrowserSignIn.error && <div className="rsi-warn">{(runnerBrowserSignIn.error as Error).message}</div>}
      <div className="rsi-hint">
        {viaCloud
          ? t('projects.runnerSignInCloudBrowserNote')
          : t('projects.runnerSignInRunnerBrowserNote')}
        {copyLink && <> {copyLink}</>}
      </div>
    </div>
  );
  const runnerBrowserGoingHere = canUseRunnerBrowser && runnerBrowserGoing;
  /** What the runner's browser is doing, once chosen. `hereInstead`: this browser's way back, as a link. */
  const runnerBrowserProgress = (hereInstead?: ReactNode) => !runnerBrowserGoingHere ? null : (
    <div className="rsi-runner-browser rsi-runner-browser-going">
      <div className="rsi-row">
        <LoadingOutlined />{' '}
        {s?.browser === 'requested'
          ? t('projects.runnerSignInBrowserOpening', { browser: browserName })
          : codeFromBrowser
            ? t('projects.runnerSignInBrowserFinishCode', { browser: browserName })
            : t('projects.runnerSignInBrowserFinish', { browser: browserName })}
      </div>
      <div className="rsi-links">
        <button className="rsi-link" onClick={showRunnerBrowser} type="button">
          {t('projects.runnerSignInShowBrowser')}
        </button>
        {codeFromBrowser && (
          <button className="rsi-link" onClick={() => setPasteInstead(true)} type="button">
            {t('projects.runnerSignInPasteInstead')}
          </button>
        )}
        {hereInstead}
      </div>
    </div>
  );
  /** Copy sign-in link, beside the page's button or, where the runner's browser is offered, at the end of its line. */
  const copyLinkButton = (url: string) => (
    <button
      className="rsi-link"
      type="button"
      onClick={() => {
        void copyText(url).then((ok) => { if (ok) setCopiedUrl(url); });
      }}
    >
      {copiedUrl === url ? t('projects.runnerSignInLinkCopied') : t('projects.runnerSignInCopyLink')}
    </button>
  );

  // The Kimi site the sign-in under way is on, kept past its URL for the wait below.
  const [signingInOn, setSigningInOn] = useState<KimiRegion | null>(null);
  useEffect(() => {
    if (engine === 'kimi' && reported === 'awaiting_approval') setSigningInOn(kimiSiteOf(s?.url));
  }, [engine, reported, s?.url]);

  // A finished sign-in does not move the engine row this card opened under: that row reads the
  // runner's last heartbeat probe, and the runner only re-probes once the CLI exits, then (an
  // older one) waits for its next check-in — half a minute at worst, with nothing pushing it here
  // and no refetch on focus. So the row kept saying "Signed out", quota withheld, directly beneath
  // this card's "this runner is ready", until the page was reloaded. Re-read the runner list until
  // that machine's own probe agrees — a single refetch on `done` would only lose the same race.
  const [awaitingProbe, setAwaitingProbe] = useState(false);
  const signedInRef = useRef(onSignedIn);
  signedInRef.current = onSignedIn;
  useEffect(() => {
    if (status !== 'done') return;
    signedInRef.current?.();
    setAwaitingProbe(true);
    // The runners query is usually already mounted by the page this card is on. Mark it stale when the
    // relay finishes so that this transition always starts a fresh list read; merely mounting a
    // second observer can otherwise reuse a just-read cache entry and leave the account rows old.
    void qc.invalidateQueries({ queryKey: runnersQuery().queryKey });
    const stop = setTimeout(() => setAwaitingProbe(false), PROBE_WAIT_MS);
    return () => clearTimeout(stop);
  }, [qc, status]);
  useQuery({
    ...runnersQuery(),
    enabled: awaitingProbe,
    refetchInterval: (q) =>
      probeReportsSignedIn(
        q.state.data as ProbedRunner[] | undefined,
        runnerId,
        engine,
        // A new account's slot is the one the runner reported adding for this sign-in.
        team && unnamed && s?.account ? s.account : account ?? (adding ? (s?.account ?? undefined) : undefined),
        // Until the runner reports the new slot, its login state may not have an account id yet.
        // The name is still known locally and keeps the poll from mistaking Default's auth for the
        // new account's sign-in.
        adding ? accountName : undefined,
        // A runner that can choose a site reports its login's: until it names this sign-in's, the
        // yes it gives may be the login on the other site that this one replaced.
        choosesSite ? (signingInOn ?? undefined) : undefined,
      )
        ? false
        : PROBE_POLL_MS,
    // The sign-in is approved in the tab this one opened, so this wait usually starts while the
    // page is backgrounded — where a paused interval would never run it.
    refetchIntervalInBackground: true,
  });

  // Submitting a code only parks it for the runner's next heartbeat — thirty seconds away at
  // worst — and the CLI still has to exchange it after that. So the POST resolving means nothing
  // has happened yet, and stopping there drops the user back on an empty form for half a minute
  // with no sign their code went anywhere. Hold the wait until the polled state actually moves:
  // to done/failed, or back to awaiting_code carrying the CLI's rejection. Submitting clears the
  // message server-side, so a message here can only be news about this paste.
  const verifying =
    submit.isPending
    || (sent && status === 'awaiting_code' && !s?.message)
    // The runner took the code from its browser and handed it to the CLI, as a paste would be.
    || (status === 'awaiting_code' && s?.browser === 'code-taken' && !s?.message);

  useEffect(() => {
    // Anything but awaiting_code — cancelled, restarted, finished — settles the paste above.
    if (status !== 'awaiting_code') setSent(false);
  }, [status]);

  useEffect(() => {
    if (!tab.current || !mine) return;
    if (status === 'failed') {
      dropTab();
      return;
    }
    if (!page) return;
    const w = tab.current;
    tab.current = null;
    if (w.closed) return;
    // The page it is going to has no business reaching back to the one that parked it.
    w.opener = null;
    w.location.replace(page);
  }, [mine, status, page]);

  // A card that goes away mid-flow can never point its tab anywhere.
  useEffect(() => dropTab, []);

  // Signed in: the viewer tab this card opened goes, as the runner closes the sign-in's tab in its browser.
  useEffect(() => {
    if (status !== 'done') return;
    const w = viewer.current;
    viewer.current = null;
    if (w && !w.closed) w.close();
  }, [status]);

  // Cursor CLI's link stops working about 23 minutes after the runner relays it (expiresAt): the card
  // counts down to it, a minute at a time.
  const cursorLink = engine === 'cursor' && status === 'awaiting_approval' && !!page;
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!cursorLink) return;
    setClock(Date.now());
    const tick = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [cursorLink]);

  if (hidden) return null;

  if (status === 'done') {
    return (
      <div className="rsi rsi-done">
        <CheckCircleFilled />{' '}{t('projects.runnerSignInReady')}
        {onDone && (
          <button className="rsi-link" onClick={onDone} type="button">
            {t('projects.runnerSignInRetryMessage')}
          </button>
        )}
      </div>
    );
  }

  // A card that starts by itself says so from the moment it opens: before its first read and while its start is on the
  // way, the button below would only start a second sign-in.
  const autoStarting = !!autoStart && (!autoStarted.current || start.isPending) && !inFlight(status);
  if (status === 'pending' || autoStarting) {
    return (
      <div className="rsi">
        <div className="rsi-row">
          <LoadingOutlined />{' '}{t('projects.runnerSignInStarting')}
        </div>
        <div className="rsi-hint">
          {t('projects.runnerSignInStartingHint')}
        </div>
        <button className="rsi-link" onClick={() => cancel.mutate()} type="button">
          {t('common.cancel')}
        </button>
      </div>
    );
  }

  if (verifying) {
    return (
      <div className="rsi">
        <div className="rsi-row">
          <LoadingOutlined />{' '}{t('projects.runnerSignInWithCode')}
        </div>
        <div className="rsi-hint">
          {t('projects.runnerSignInWithCodeHint')}
        </div>
        <button className="rsi-link" onClick={() => cancel.mutate()} type="button">
          {t('common.cancel')}
        </button>
      </div>
    );
  }

  // Cursor CLI's `agent login` prints one link and waits on it (docs/cursor-runtime-contract.md §9):
  // nothing comes back through here — the runner sees the sign-in finish — so the card offers the link,
  // in this browser or another, says how long it lasts, and waits.
  if (cursorLink && page) {
    const signInUrl = page;
    const left = s?.expiresAt ? Math.ceil((Date.parse(s.expiresAt) - clock) / 60_000) : null;
    return (
      <div className="rsi">
        <div className="rsi-hint">
          {adding ? (
            <>{renderSegments(segments('projects.runnerSignInCursorAdding'), { 0: (children) => <b>{children}</b> })}</>
          ) : account ? (
            <>{renderSegments(segments('projects.runnerSignInCursorAgain'), { 0: (children) => <b>{children}</b> })}</>
          ) : (
            <>{renderSegments(segments('projects.runnerSignInCursorThis'), { 0: (children) => <b>{children}</b> })}</>
          )}
        </div>
        <div className="rsi-actions">
          <a className="rsi-open" href={signInUrl} target="_blank" rel="noopener noreferrer">
            <ExportOutlined /> {offersRunnerBrowser ? t('projects.runnerSignInInThisBrowser') : t('projects.runnerSignInOpenCursor')}
          </a>
          {offersRunnerBrowser ? runnerBrowserButton : copyLinkButton(signInUrl)}
        </div>
        {offersRunnerBrowser && runnerBrowserNote(copyLinkButton(signInUrl))}
        {runnerBrowserProgress()}
        <div className="rsi-row">
          <LoadingOutlined />{' '}{t('projects.runnerSignInWaitingYou')}
          {left !== null && (
            <span className="rsi-expiry">
              {' '}· {left > 0 ? t('projects.runnerSignInLinkExpires', { minutes: String(left) }) : t('projects.runnerSignInLinkExpired')}
            </span>
          )}
        </div>
        <button className="rsi-link" onClick={() => cancel.mutate()} type="button">
          {t('common.cancel')}
        </button>
      </div>
    );
  }

  // Device flow: the code goes to the browser, not back through here, so all we can do is show
  // both halves and wait for the CLI to finish approving itself. The code comes first, and the one
  // press both copies it and opens the page it goes into (VS Code's "Copy & Continue to GitHub"), so
  // what is left over there is a paste.
  if (status === 'awaiting_approval' && page) {
    // Kimi's page belongs to one of its two sites, named so the user knows which account it wants.
    const site = engine === 'kimi' ? kimiSiteOf(page) : null;
    const other: KimiRegion = site === 'global' ? 'mainland-cn' : 'global';
    const userCode = s?.userCode;
    const cancelLink = (
      <button className="rsi-link" onClick={() => cancel.mutate()} type="button">
        {t('common.cancel')}
      </button>
    );
    return (
      <div className="rsi">
        <div className="rsi-hint">
          {adding && site ? (
            <>
              {renderSegments(segments('projects.runnerSignInKimiAdding', { domain: KIMI_SITE[site].domain }), { 0: (children) => <b>{children}</b> })}
            </>
          ) : adding ? (
            <>
              {renderSegments(segments('projects.runnerSignInOtherAccount'), { 0: (children) => <b>{children}</b> })}
            </>
          ) : site ? (
            <>
              {renderSegments(segments('projects.runnerSignInKimiYours', { domain: KIMI_SITE[site].domain }), { 0: (children) => <b>{children}</b> })}
            </>
          ) : (
            t('settings.accountCopyEnterCode')
          )}
        </div>
        {/* Its own copy button, for whoever signs in somewhere other than this browser (the
            runner's browser, a phone) and wants the code without opening a page here. */}
        <div className="rsi-usercode">
          <span className="rsi-usercode-text">{userCode}</span>
          {userCode && (
            <button
              className={copiedCode ? 'rsi-usercode-copy rsi-usercode-copied' : 'rsi-usercode-copy'}
              type="button"
              onClick={() => {
                void copyText(userCode).then((ok) => { if (ok) setCopiedCode(true); });
              }}
            >
              {copiedCode ? <CheckOutlined /> : <CopyOutlined />} {copiedCode ? t('settings.accountCopyCopied') : t('settings.runnerCopy')}
            </button>
          )}
        </div>
        <div className="rsi-actions">
          <a
            className="rsi-open"
            href={page}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              if (userCode) void navigator.clipboard?.writeText(userCode).catch(() => undefined);
            }}
          >
            <ExportOutlined />{' '}
            {userCode
              ? site
                ? t('projects.runnerSignInCopyAndOpen', { domain: KIMI_SITE[site].domain })
                : t('settings.accountCopyCopyCodeAndOpen')
              : site
                ? t('projects.runnerSignInOpenDomain', { domain: KIMI_SITE[site].domain })
                : t('settings.accountCopyOpenPage')}
          </a>
          {offersRunnerBrowser && runnerBrowserButton}
        </div>
        {offersRunnerBrowser && runnerBrowserNote()}
        {runnerBrowserProgress()}
        <div className="rsi-row">
          <LoadingOutlined />{' '}{t('projects.runnerSignInWaitingApproval')}
        </div>
        {/* The wrong site is the one mistake the user can't see until they are on its page: their
            account isn't there. Starting over on the other one is a single press. */}
        {site ? (
          <div className="rsi-links">
            {cancelLink}
            <button className="rsi-link" onClick={() => begin(kimiSiteToName(other))} type="button">
              {t('projects.runnerSignInUseOther', { domain: KIMI_SITE[other].domain })}
            </button>
          </div>
        ) : (
          cancelLink
        )}
      </div>
    );
  }

  if (status === 'awaiting_code' && page) {
    const signInUrl = page;
    return (
      <div className="rsi">
        {/* A rejected code lands back here with the SAME url still valid — the CLI keeps waiting
            on that challenge — so the message is what tells the user anything changed. */}
        {s?.message && <div className="rsi-warn">{s.message}</div>}
        {offersRunnerBrowser && <div className="rsi-q">{t('projects.runnerSignInWhere')}</div>}
        {/* Once the runner's browser is chosen, what it is doing leads; this browser stays a link away. */}
        {!runnerBrowserGoingHere && (
          <div className="rsi-actions">
            <a className="rsi-open" href={signInUrl} target="_blank" rel="noopener noreferrer">
              <ExportOutlined /> {offersRunnerBrowser ? t('projects.runnerSignInInThisBrowser') : t('settings.accountCopyOpenPage')}
            </a>
            {offersRunnerBrowser ? runnerBrowserButton : copyLinkButton(signInUrl)}
          </div>
        )}
        {offersRunnerBrowser && runnerBrowserNote(copyLinkButton(signInUrl))}
        {runnerBrowserProgress(
          <a className="rsi-link" href={signInUrl} target="_blank" rel="noopener noreferrer">
            {t('projects.runnerSignInOpenHere')}
          </a>,
        )}
        {!codeFromBrowser && (
          <>
            {canUseRunnerBrowser && <div className="rsi-sep" />}
            <div className="rsi-hint">
              {canUseRunnerBrowser
                ? t('projects.runnerSignInPasteAfter')
                : t('settings.accountCopyApproveThenPaste')}
            </div>
            <div className="rsi-form">
              <input
                className="rsi-input"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t('settings.accountCopyPasteTheCode')}
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && code.trim()) submit.mutate(code);
                }}
              />
              <button
                className="rsi-btn"
                disabled={!code.trim()}
                onClick={() => submit.mutate(code)}
                type="button"
              >
                {t('settings.accountCopySubmit')}
              </button>
            </div>
          </>
        )}
        {err && <div className="rsi-warn">{err.message}</div>}
        <button className="rsi-link" onClick={() => cancel.mutate()} type="button">
          {t('common.cancel')}
        </button>
      </div>
    );
  }

  const failureNote = status === 'failed' && failure && (
    <>
      <div className="rsi-warn">{failure}</div>
      {/* What the CLI asks for before it will sign in, such as Google's account verification. */}
      {page && !refused && (
        <div className="rsi-actions">
          <a className="rsi-open" href={page} target="_blank" rel="noopener noreferrer">
            <ExportOutlined /> {t('sessions.readerLinkOpen')}
          </a>
        </div>
      )}
    </>
  );

  // Idle, or a failed attempt the user can retry. The two ways back in sit side by side here:
  // signing in fixes this one machine with the account the user already pays for; a key fixes
  // every runner at once but has to be issued and pasted. Neither is the obvious default, so
  // they are shown as a choice, with the one that needs nothing new leading.
  //
  // Kimi's sign-in is itself a choice: kimi.com and kimi.ai keep separate accounts, and left to
  // itself the CLI goes to the site its installer came from. So the press that starts it picks the
  // site, and nothing is picked for the user — guessing wrong costs a trip to the other site's page.
  if (engine === 'kimi') {
    return (
      <div className="rsi">
        {failureNote}
        {err && <div className="rsi-warn">{err.message}</div>}
        <div className="rsi-q">{t('projects.runnerSignInWhichKimi')}</div>
        <div className="rsi-sites">
          {KIMI_REGIONS.map((region) => (
            <button
              key={region}
              className="rsi-site"
              type="button"
              disabled={start.isPending || kimiRunner.isPending || (adding && !accountName.trim())}
              onClick={() => begin(kimiSiteToName(region))}
            >
              <span className="rsi-site-name">
                {KIMI_SITE[region].domain}
                {currentSite === region && <span className="rsi-site-tag">{t('sessions.pickerCurrent')}</span>}
              </span>
              <span className="rsi-site-sub">{t(KIMI_SITE[region].where)}</span>
            </button>
          ))}
          {onUseApiKey && (
            <button className="rsi-btn-alt" onClick={onUseApiKey} type="button">
              {t('sessions.welcomeUseApiKey')}
            </button>
          )}
          {onCancel && (
            <button className="rsi-link" onClick={onCancel} type="button">
              {t('common.cancel')}
            </button>
          )}
        </div>
        <div className="rsi-hint">{t('projects.runnerSignInKimiSites')}</div>
        {onUseApiKey && (
          <div className="rsi-hint">
            {t('sessions.welcomeKeyHint')}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="rsi">
      {engine === 'antigravity' && <GoogleSignInTerms />}
      {failureNote}
      {err && <div className="rsi-warn">{err.message}</div>}
      <div className="rsi-actions">
        <button
          className="rsi-btn"
          onClick={() => begin()}
          disabled={start.isPending || (adding && !accountName.trim())}
          type="button"
        >
          {start.isPending
            ? t('common.menuBarStarting')
            : status === 'failed'
              ? // Cursor's link is what ran out or failed: a new run of `agent login` hands a new one.
                engine === 'cursor'
                ? t('projects.runnerSignInNewLink')
                : t('projects.runnerSignInTryAgain', { engine: ENGINE_NAME[engine] })
              : engine === 'antigravity' ? t('settings.accountCopySignInWithGoogle') : t('sessions.composerSignInTo', { account: ENGINE_NAME[engine] })}
        </button>
        {onUseApiKey && (
          <button className="rsi-btn-alt" onClick={onUseApiKey} type="button">
            {t('sessions.welcomeUseApiKey')}
          </button>
        )}
        {onCancel && (
          <button className="rsi-link" onClick={onCancel} type="button">
            {t('common.cancel')}
          </button>
        )}
      </div>
      {onUseApiKey && (
        // Both halves earn their words. "This runner" is the limit of a sign-in — the next
        // machine to run this workspace needs its own. And a key is not self-applying: it arrives
        // as a provider whose models sit in the picker, so saying "account-wide" alone would
        // leave the user staring at a saved key wondering why nothing changed.
        <div className="rsi-hint">
          {t('sessions.welcomeKeyHint')}
        </div>
      )}
    </div>
  );
}
