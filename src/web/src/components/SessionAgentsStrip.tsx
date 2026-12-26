import { useState } from "react";
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  DesktopOutlined,
  LoadingOutlined,
  RightOutlined,
} from "@ant-design/icons";
import type { createTranslator, SubagentRunView } from "@orbit/shared";
import { useLocale } from "../lib/locale";
import {
  agentModelLabel,
  agentPlace,
  agentRunIsOwn,
  agentShortName,
  subagentDuration,
  subagentIsQueued,
  subagentRunFailed,
  subagentSessionSummary,
  type AgentMachineCount,
  type AgentParent,
  type SubagentSessionSummary,
} from "../lib/subagentRuns";
import { spanWords } from "../lib/timeWords";
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from "./ui/Tooltip";

type TranslateFn = ReturnType<typeof createTranslator>["t"];

/** The `delegate` block a run was started from, where it is on the page (ToolView marks it). */
const delegateBlockOf = (toolUseId: string, runId?: string): HTMLElement | null =>
  typeof document === "undefined"
    ? null
    : (Array.from(
        document.querySelectorAll<HTMLElement>("[data-delegate-call]"),
      ).find(
        (block) =>
          block.dataset.delegateCall === toolUseId ||
          (!!runId && block.dataset.subagentRun === runId),
      ) ?? null);

/**
 * The composer band's line for the session's Agents (`mcp__orbit__delegate`), between the Tasks card and the
 * branch bar: Apple's `AgentsBandRow` and `AgentsList` (docs/mocks/agents-band-models; no cost, as the Apple
 * clients dropped it). Folded, it says what the running one is doing and where it runs: its machine and its
 * model, when either is not the session's own. With none running it says where the work went: how many
 * machines, then each model with how many runs took it. A failed run is not counted on the line: the reader
 * can do nothing about it (the agent that started it was told); its row in the list keeps its red ✕. Always
 * one line: narrower, the models after the first fold into "+n", then the words give way to the marks. It
 * opens in place, as Background processes does, to every run, the running ones first, in one list with no
 * headings. A row folds the list, scrolls the conversation to the run's block and opens it. Absent until the
 * session has started one. Drawn in the Background processes tray's shell (`.bg-tray`) and rows (`.bg-shell`).
 */
export function SessionAgentsStrip({
  runs,
  parent,
}: {
  runs: ReadonlyMap<string, SubagentRunView>;
  /** The session's own engine and model: a run on both, on this machine, adds no chip. */
  parent?: AgentParent;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const summary = subagentSessionSummary(runs.values(), parent);
  if (!summary) return null;
  const band = bandWords(summary, t);
  const toggle = () => setOpen((o) => !o);
  const reveal = (toolUseId: string, runId?: string) => {
    setOpen(false);
    const block = delegateBlockOf(toolUseId, runId);
    if (!block) return;
    // Opened the way the reader opens it: its own row's toggle.
    if (!block.classList.contains("is-open"))
      block.querySelector<HTMLElement>(".chat-tool-row")?.click();
    block.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const row = (run: SubagentRunView) => {
    const facts = <RowFacts run={run} />;
    return (
      <div key={run.toolUseId} className="bg-shell ag-row">
        <div
          className="bg-shell-head"
          role="button"
          onClick={() => reveal(run.toolUseId, run.runId)}
        >
          <RunGlyph
            running={run.status === "RUNNING" && !subagentIsQueued(run)}
            queued={subagentIsQueued(run)}
            failed={subagentRunFailed(run)}
            stopped={run.status === "STOPPED"}
          />
          <Tooltip content={run.description ?? run.type} truncatedOnly>
            <span className="bg-shell-cmd ag-title">
              {run.description ?? run.type}
            </span>
          </Tooltip>
          {facts}
          <span className="bg-shell-caret">
            <RightOutlined />
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className={`bg-tray ag-tray${open ? " bg-open" : ""}`}>
      <div
        className="bg-tray-row ag-line"
        onClick={toggle}
        aria-label={spokenLine(summary, band, t)}
      >
        <span className="bg-tray-ico chat-subagent-icon ag-mark">✦</span>
        <span className="bg-tray-title ag-head">{t("sessions.subagentAgents")}</span>
        <Tooltip content={band} truncatedOnly>
          <span className="bg-tray-count ag-band">
            {band}
          </span>
        </Tooltip>
        <Spread summary={summary} parent={parent} />
        <span className="wt-spacer" />
        {summary.running > 0 ? (
          <RunGlyph running failed={false} />
        ) : summary.queued > 0 ? (
          <RunGlyph running={false} queued failed={false} />
        ) : null}
        <button
          type="button"
          className="wt-expand"
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          aria-label={t(open ? "sessions.subagentHideAgents" : "sessions.subagentShowAgents")}
        >
          {open ? "▾" : "▸"}
        </button>
      </div>
      {open && (
        <div className="bg-tray-list">
          {summary.rows.map(row)}
        </div>
      )}
    </div>
  );
}

/**
 * The words after "Agents": the summary's `band`, in the interface's language. What the newest running run is
 * doing, led by how many when several run; the waiting ones alone when none runs; the count at rest.
 */
function bandWords({ count, running, queued, current }: SubagentSessionSummary, t: TranslateFn): string {
  if (running === 0 && queued === 0) return `${count}`;
  const runningWords = t("sessions.displayCountRunning", { count: String(running) });
  const queuedWords = t("sessions.displayCountQueued", { count: String(queued) });
  if (running > 0 && queued > 0) return `${runningWords} · ${queuedWords}`;
  const going = running > 0 ? runningWords : queuedWords;
  const newest = current?.description?.trim();
  if (!newest) return `${count} · ${going}`;
  if (running + queued > 1) return `${going} · ${newest}`;
  return running > 0 ? newest : `${t("sessions.subagentWaitingForSlot")} · ${newest}`;
}

/** Running, queued, failed, stopped or done, in the tool cards' own marks. */
function RunGlyph({
  running,
  queued = false,
  failed,
  stopped = false,
}: {
  running: boolean;
  queued?: boolean;
  failed: boolean;
  stopped?: boolean;
}) {
  const { t } = useLocale();
  if (queued) return <ClockCircleOutlined className="chat-tool-status queued" aria-label={t("sessions.subagentQueued")} />;
  if (running)
    return <LoadingOutlined spin className="chat-tool-status running" />;
  if (failed) return <CloseCircleFilled className="chat-tool-status err" />;
  if (stopped) return <span className="chat-tool-status stopped" role="img" aria-label={t("sessions.subagentStopped")} />;
  return <CheckCircleFilled className="chat-tool-status ok" />;
}

/** Where the folded line says the work went: the running run's machine and model, or every machine and model. */
function Spread({
  summary,
  parent,
}: {
  summary: SubagentSessionSummary;
  parent?: AgentParent;
}) {
  const { t } = useLocale();
  const current = summary.current;
  if (summary.running > 0 || summary.queued > 0) {
    if (!current) return null;
    const label = agentModelLabel(current);
    return (
      <>
        <PlaceFact run={current} />
        {label && !agentRunIsOwn(current, parent) && (
          <AgentChip engine={current.engine ?? parent?.engine ?? null} label={label} />
        )}
      </>
    );
  }
  if (!summary.spread) return null;
  const [first, ...rest] = summary.models;
  return (
    <>
      {summary.elsewhere && (
        <MachineFact
          text={`${summary.machines.length}`}
          word={t("sessions.subagentMachinesWord")}
          title={machinesTitle(summary.machines, t)}
        />
      )}
      {first && <AgentChip engine={first.engine} label={first.label} count={first.count} />}
      {rest.map((m) => (
        <AgentChip
          key={`${m.engine}:${m.label}`}
          engine={m.engine}
          label={m.label}
          count={m.count}
          extra
        />
      ))}
      {rest.length > 0 && <span className="ag-more">+{rest.length}</span>}
    </>
  );
}

/** `[C] Opus 5.5 ×9`: the coding agent's letter mark in its colour, the model, and how many runs took it. */
function AgentChip({
  engine,
  label,
  count,
  extra,
}: {
  engine: string | null;
  label: string;
  count?: number;
  /** Not the most-used model: folded into "+n" when the line is narrow. */
  extra?: boolean;
}) {
  const name = engine ? agentShortName(engine) : null;
  return (
    <Tooltip content={name && !label.startsWith(name) ? `${name} · ${label}` : label} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span
        className={`ag-chip${extra ? " ag-chip-extra" : ""}`}
        data-engine={engine ?? undefined}
      >
        {name && <i className="ag-chip-mark">{name.charAt(0)}</i>}
        <span className="ag-chip-name">{label}</span>
        {count !== undefined && <span className="ag-chip-n">×{count}</span>}
      </span>
    </Tooltip>
  );
}

/** `🖥 orbit-op`, or `🖥 4 machines` whose word gives way when the line is narrow. */
function MachineFact({
  text,
  word,
  title,
}: {
  text: string;
  word?: string;
  title?: string;
}) {
  return (
    <Tooltip content={title} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="ag-fact">
        <DesktopOutlined />
        {text}
        {word && <span className="ag-word">{word}</span>}
      </span>
    </Tooltip>
  );
}

/** A run's machine, or its workspace when that has one machine; hovering a machine adds its workspace. */
function PlaceFact({ run }: { run: SubagentRunView }) {
  const { t } = useLocale();
  const place = agentPlace(run);
  if (!place) return null;
  const title =
    run.machineName && run.workspaceName
      ? t("sessions.subagentPlaceIn", { machine: run.machineName, workspace: run.workspaceName })
      : undefined;
  return <MachineFact text={place} title={title} />;
}

/** What hovering the machine count lists: every place, with how many runs ran there. */
const machinesTitle = (machines: AgentMachineCount[], t: TranslateFn): string =>
  [
    t("sessions.subagentRanOn"),
    ...machines.map((m) => `${m.name ?? t("sessions.subagentThisMachine")} · ${m.count}`),
  ].join("\n");

/** A row's facts: its machine, its model, then read-only, a writer's file count and its time. */
function RowFacts({ run }: { run: SubagentRunView }) {
  const { t } = useLocale();
  const label = agentModelLabel(run);
  const files =
    run.status === "DONE" && !run.readonly && run.changedFiles.length > 0
      ? t("sessions.trayFiles", { count: run.changedFiles.length })
      : null;
  const duration = subagentDuration(run);
  const queuedPos = subagentIsQueued(run)
    ? run.slotWait.position != null
      ? t("sessions.subagentQueuePosition", { position: String(run.slotWait.position) })
      : t("sessions.subagentQueued")
    : null;
  return (
    <span className="bg-shell-age ag-facts">
      {queuedPos && <span className="chat-subagent-end-chip is-queued">{queuedPos}</span>}
      <PlaceFact run={run} />
      {label && <AgentChip engine={run.engine} label={label} />}
      {run.readonly && <span className="ag-fact">{t("sessions.subagentReadOnly")}</span>}
      {files && <span>{files}</span>}
      {duration && <span className="ag-dur">{spanWords(duration, t)}</span>}
    </span>
  );
}

/** What a screen reader hears for the folded line: `Agents: 12, 4 machines, Opus 5.5 9 runs`. */
function spokenLine(summary: SubagentSessionSummary, band: string, t: TranslateFn): string {
  const parts = [t("sessions.subagentSpoken", { band })];
  const current = summary.current;
  if (summary.running > 0 || summary.queued > 0) {
    const place = current && agentPlace(current);
    if (place) parts.push(t("sessions.transcriptOnPlace", { place }));
  } else {
    if (summary.spread) {
      if (summary.elsewhere) parts.push(t("sessions.subagentMachines", { count: String(summary.machines.length) }));
      for (const m of summary.models)
        parts.push(`${m.label} ${t("sessions.subagentRuns", { count: m.count })}`);
    }
  }
  return parts.join(t("sessions.transcriptListSeparator"));
}
