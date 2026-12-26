import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { meQuery } from '../lib/queries';
import { useLocale } from '../lib/locale';
import { Drawer } from './ui/Drawer';
import { Segmented } from './ui/Segmented';
import {
  AGENT_TOOLS_ENGINES,
  AGENT_TOOLS_GUIDE,
  agentToolsFamilyRows,
  agentToolsLayers,
  agentToolsMode,
  agentToolsSections,
  agentToolsStatus,
  agentToolsWithheldReasons,
  defaultCarrier,
  engineName,
  type AgentToolsEngine,
  type AgentToolsLayer,
  type AgentToolsReport,
} from '../lib/agentTools';
import { ago } from '../lib/runnerEngines';
import './AgentToolsDrawer.css';

/**
 * Agent tools (docs/mocks/agent-tools/01-board.png, approved 2026-11-14): what an agent in Orbit can reach and what
 * it was told. Read-only — no switch or form lives here; the switches stay where they are and the drawer says where.
 *
 * On a session it shows that session's real connection, from the report its runner sent (lib/agentTools): whether
 * the engine started Orbit's MCP server and, if not, in the engine's own words why; the tools it lists by family and
 * why one is short; what its permission mode means for Orbit's calls; and the instructions it reads, in order, with
 * their role. On a workspace it shows what a session there is given, per engine. Both end with "How agents use
 * Orbit", the guide generated from the operation catalogue.
 */
export type AgentToolsDrawerProps =
  | {
      mode: 'session';
      open: boolean;
      onClose: () => void;
      report: AgentToolsReport | null | undefined;
      /** The session's engine, for a session whose runner sent no report. */
      engine: string | null | undefined;
      /** The mode the session's engine is actually running in, as the server recorded it; else the mode
       *  it will start in (docs/mocks/permission-mode-actual). */
      permissionMode: string | null | undefined;
      /** Why that is not the mode the owner asked for, as the composer's Mode capsule says it; null when it is. */
      modeGap?: { lead: string; rest: string } | null;
      now?: number;
    }
  | {
      mode: 'workspace';
      open: boolean;
      onClose: () => void;
      workspaceName: string;
      /** The workspace's runtime instructions (appendSystemPrompt), and whether it replaces the engine's prompt. */
      instructions: string;
      baseInstructions: boolean;
      onEditInstructions?: () => void;
    };

/** The account's Session orchestration switch as it is now (absent means on, as Settings reads it). */
function useOrchestrationOn(): boolean {
  const me = useQuery(meQuery());
  return me.data?.preferences?.enableOrchestration ?? true;
}

export function AgentToolsDrawer(props: AgentToolsDrawerProps) {
  const { t } = useLocale();
  const title = props.mode === 'workspace'
    ? t('sessions.agentToolsTitleWorkspace', { name: props.workspaceName })
    : t('sessions.consoleAgentTools');
  return (
    <Drawer open={props.open} onClose={props.onClose} title={title} width={560} className="agent-tools-drawer">
      {props.mode === 'session' ? <SessionAgentTools {...props} /> : <WorkspaceAgentTools {...props} />}
    </Drawer>
  );
}

function SessionAgentTools({
  report,
  engine,
  permissionMode,
  modeGap,
  now = Date.now(),
}: Extract<AgentToolsDrawerProps, { mode: 'session' }>) {
  const { t } = useLocale();
  const orchestrationOn = useOrchestrationOn();
  const status = agentToolsStatus(report, engine);
  const shownEngine = report?.engine ?? engine ?? '';
  const mode = agentToolsMode(permissionMode ?? report?.permissionMode);
  const modeLabel = mode?.label ?? permissionMode ?? report?.permissionMode ?? '';
  return (
    <div className="agent-tools">
      <p className="agent-tools-sub">{t('sessions.agentToolsSubSession')}</p>

      <section className={`agent-tools-status is-${status.tone}`} aria-label={t('sessions.agentToolsConnectionAria')}>
        <div className="agent-tools-status-top">
          <span className="agent-tools-dot" aria-hidden />
          <span className="agent-tools-status-word">{status.word}</span>
          {report?.at && <span className="agent-tools-status-when">{t('sessions.agentToolsReportedAgo', { ago: ago(report.at, now) })}</span>}
        </div>
        <div className="agent-tools-status-line">{status.line}</div>
        {(status.detail || status.fallback) && (
          <div className="agent-tools-status-why">
            {status.detail && <code className="agent-tools-quote">{status.detail}</code>}
            {status.fallback}
          </div>
        )}
        {report && (
          <div className="agent-tools-versions">
            {t('sessions.agentToolsVersions', {
              contract: report.versions.contract,
              catalog: report.versions.catalog,
              primer: report.versions.primer,
              guide: report.versions.guide,
            })}
          </div>
        )}
      </section>

      <section className="agent-tools-sec">
        <h3 className="agent-tools-sec-title">
          {t('sessions.agentToolsSecTools')} <small>{t('sessions.agentToolsSecToolsHint')}</small>
        </h3>
        <div className="agent-tools-card">
          {report ? (
            <>
              <div className="agent-tools-families">
                {agentToolsFamilyRows(report).map((row) => (
                  <div key={row.id} className={`agent-tools-family is-${row.tone}`}>
                    <span className="agent-tools-dot" aria-hidden />
                    <span className="agent-tools-family-label">{row.label}</span>
                    <span className="agent-tools-family-count">
                      {row.reason && row.served === 0 && row.reason !== 'not_connected'
                        ? t('sessions.agentToolsFamilyOff')
                        : row.served < row.total
                          ? t('sessions.agentToolsFamilyOf', { served: String(row.served), total: String(row.total) })
                          : row.total}
                    </span>
                  </div>
                ))}
              </div>
              <div className="agent-tools-why">
                {(() => {
                  const reasons = agentToolsWithheldReasons(report);
                  if (reasons.length > 0) return reasons.map((r) => <p key={r}>{r}</p>);
                  return <p>{orchestrationOn ? AGENT_TOOLS_GUIDE.orchestration.on : AGENT_TOOLS_GUIDE.orchestration.off}</p>;
                })()}
                {report.switches.orchestration !== orchestrationOn && (
                  <p>
                    {t(orchestrationOn ? 'sessions.agentToolsOrchestrationTurnedOn' : 'sessions.agentToolsOrchestrationTurnedOff')}
                  </p>
                )}
              </div>
            </>
          ) : (
            <div className="agent-tools-why">
              <p>{t('sessions.agentToolsWaitingReport')}</p>
              <p>{orchestrationOn ? AGENT_TOOLS_GUIDE.orchestration.on : AGENT_TOOLS_GUIDE.orchestration.off}</p>
            </div>
          )}
        </div>
      </section>

      {mode && (
        <section className="agent-tools-sec">
          <h3 className="agent-tools-sec-title">
            {t('sessions.agentToolsSecPermission')} <small>{modeLabel}</small>
          </h3>
          <div className="agent-tools-card">
            {modeGap && (
              <p className="agent-tools-plain agent-tools-mode-gap">
                <b>{modeGap.lead}</b> {modeGap.rest}
              </p>
            )}
            <p className="agent-tools-plain">{mode.orbit}</p>
          </div>
        </section>
      )}

      <Instructions
        engine={shownEngine}
        facts={{
          base: report?.instructions.base ?? false,
          workspace: report?.instructions.workspace ?? false,
          carrier: report?.instructions.carrier ?? defaultCarrier(shownEngine),
        }}
        workspaceChars={report?.instructions.workspaceChars}
        skill={report?.skill}
      />

      <HowAgentsUseOrbit examplesOpen={false} />
    </div>
  );
}

function WorkspaceAgentTools({
  instructions,
  baseInstructions,
  onEditInstructions,
}: Extract<AgentToolsDrawerProps, { mode: 'workspace' }>) {
  const { t } = useLocale();
  const orchestrationOn = useOrchestrationOn();
  const [engine, setEngine] = useState<AgentToolsEngine>('claude');
  const chars = Array.from(instructions.trim()).length;
  return (
    <div className="agent-tools">
      <p className="agent-tools-sub">
        {t('sessions.agentToolsSubWorkspace')}
      </p>
      <section className="agent-tools-sec">
        <h3 className="agent-tools-sec-title">
          {t('sessions.agentToolsSecInstructions')} <small>{t('sessions.agentToolsSecInstructionsWorkspace')}</small>
        </h3>
        <Segmented
          aria-label={t('sessions.agentToolsEngineAria')}
          size="small"
          className="agent-tools-engine"
          value={engine}
          onValueChange={setEngine}
          options={AGENT_TOOLS_ENGINES.map((e) => ({ value: e, label: engineName(e) }))}
        />
        <InstructionList
          engine={engine}
          layers={agentToolsLayers(engine, { base: baseInstructions, workspace: chars > 0, carrier: defaultCarrier(engine) })}
          workspaceChars={chars}
          onEditInstructions={onEditInstructions}
        />
        <p className="agent-tools-foot">{AGENT_TOOLS_GUIDE.instructionsNote}</p>
      </section>
      <section className="agent-tools-sec">
        <h3 className="agent-tools-sec-title">{t('sessions.agentToolsSecOrchestration')}</h3>
        <div className="agent-tools-card">
          <p className="agent-tools-plain">{orchestrationOn ? AGENT_TOOLS_GUIDE.orchestration.on : AGENT_TOOLS_GUIDE.orchestration.off}</p>
        </div>
      </section>
      <HowAgentsUseOrbit examplesOpen />
    </div>
  );
}

function Instructions({
  engine,
  facts,
  workspaceChars,
  skill,
}: {
  engine: string;
  facts: { base: boolean; workspace: boolean; carrier: string };
  workspaceChars?: number;
  skill?: AgentToolsReport['skill'];
}) {
  const { t } = useLocale();
  const measured = (AGENT_TOOLS_ENGINES as readonly string[]).includes(engine);
  return (
    <section className="agent-tools-sec">
      <h3 className="agent-tools-sec-title">
        {t('sessions.agentToolsSecInstructions')}{' '}
        <small>
          {measured ? t('sessions.agentToolsSecInstructionsMeasured', { engine: engineName(engine) }) : t('sessions.agentToolsSecInstructionsUnmeasured')}
        </small>
      </h3>
      {measured ? (
        <InstructionList engine={engine} layers={agentToolsLayers(engine, facts)} workspaceChars={workspaceChars} skill={skill} />
      ) : (
        <div className="agent-tools-card">
          <p className="agent-tools-plain">
            {t('sessions.agentToolsInstructionsUnmeasuredBody', { engine: engineName(engine) })}
          </p>
        </div>
      )}
      {measured && <p className="agent-tools-foot">{AGENT_TOOLS_GUIDE.instructionsNote}</p>}
    </section>
  );
}

function InstructionList({
  engine,
  layers,
  workspaceChars,
  skill,
  onEditInstructions,
}: {
  engine: string;
  layers: AgentToolsLayer[];
  workspaceChars?: number;
  skill?: AgentToolsReport['skill'];
  onEditInstructions?: () => void;
}) {
  const { t } = useLocale();
  return (
    <ol className="agent-tools-card agent-tools-layers" aria-label={t('sessions.agentToolsInstructionsAria', { engine: engineName(engine) })}>
      {layers.map((layer, i) => (
        <li key={`${layer.id}-${i}`} className="agent-tools-layer">
          <span className="agent-tools-num">{i + 1}</span>
          <div className="agent-tools-layer-text">
            <div className="agent-tools-layer-title">
              {layer.title} <span className={`agent-tools-role is-${layer.role}`}>{layer.roleLabel}</span>
            </div>
            <div className="agent-tools-layer-detail">
              {layer.id === 'skill' && skill && skillWord(skill, t)}
              {layer.detail}
              {layer.id === 'workspace' && workspaceChars ? t('sessions.agentToolsWorkspaceChars', { count: String(workspaceChars) }) : null}
              {layer.id === 'workspace' && onEditInstructions ? (
                <>
                  {' '}
                  <button type="button" className="agent-tools-link" onClick={onEditInstructions}>
                    {t('common.edit')}
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** What became of the playbooks on this session, ahead of what they are. */
function skillWord(skill: AgentToolsReport['skill'], t: ReturnType<typeof useLocale>['t']): string {
  if (!skill.offered) {
    return skill.reason
      ? t('sessions.agentToolsSkillNotOfferedReason', { reason: skill.reason })
      : t('sessions.agentToolsSkillNotOffered');
  }
  if (skill.loaded === true) return t('sessions.agentToolsSkillLoaded');
  if (skill.loaded === false) return t('sessions.agentToolsSkillOfferedUnlisted');
  return t('sessions.agentToolsSkillOffered');
}

function HowAgentsUseOrbit({ examplesOpen }: { examplesOpen: boolean }) {
  const { t } = useLocale();
  const guide = AGENT_TOOLS_GUIDE;
  return (
    <>
      {examplesOpen && (
        <section className="agent-tools-sec">
          <h3 className="agent-tools-sec-title">
            {t('sessions.agentToolsSecTryAsking')} <small>{t('sessions.agentToolsSecTryAskingHint')}</small>
          </h3>
          <Examples />
        </section>
      )}
      <section className="agent-tools-sec">
        <h3 className="agent-tools-sec-title">
          {t('sessions.agentToolsSecHowAgentsUse')} <small>{t('sessions.agentToolsSecHowAgentsUseHint')}</small>
        </h3>
        <div className="agent-tools-card">
          {agentToolsSections().map((section) => (
            <details key={section.id} className="agent-tools-fold">
              <summary>
                {section.title}
                {section.id === 'troubleshooting' && <span className="agent-tools-fold-hint">{t('sessions.agentToolsSymptoms', { count: String(guide.troubleshooting.length) })}</span>}
              </summary>
              <div className="agent-tools-fold-body">
                <p>{section.lead}</p>
                <ul>
                  {section.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
                {section.id === 'troubleshooting' && (
                  <dl className="agent-tools-troubles">
                    {guide.troubleshooting.map((item) => (
                      <div key={item.id} className="agent-tools-trouble">
                        <dt>
                          {item.symptom}
                          {item.code && <code>{item.code}</code>}
                        </dt>
                        <dd>
                          {item.cause} {item.fix}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {section.asks && section.asks.length > 0 && (
                  <p className="agent-tools-asks">{t('sessions.agentToolsTryAskingLine', { asks: section.asks.map((a) => `“${a}”`).join(' · ') })}</p>
                )}
              </div>
            </details>
          ))}
          {!examplesOpen && (
            <details className="agent-tools-fold">
              <summary>
                {t('sessions.agentToolsSecTryAsking')}<span className="agent-tools-fold-hint">{t('sessions.agentToolsExamples', { count: String(guide.examples.length) })}</span>
              </summary>
              <div className="agent-tools-fold-body">
                <Examples />
              </div>
            </details>
          )}
        </div>
      </section>
    </>
  );
}

function Examples() {
  const { t } = useLocale();
  return (
    <div className="agent-tools-card agent-tools-examples">
      {AGENT_TOOLS_GUIDE.examples.map((ex) => (
        <div key={ex.id} className="agent-tools-example">
          <div className="agent-tools-ask">“{ex.ask}”</div>
          <div className="agent-tools-does">{ex.does}</div>
          <div className="agent-tools-proof">{t('sessions.agentToolsProof', { proof: ex.proof })}</div>
        </div>
      ))}
    </div>
  );
}

/** The session menu's line for the drawer: the word and tone the drawer opens with. */
export function agentToolsMenuStatus(report: AgentToolsReport | null | undefined, engine: string | null | undefined) {
  const status = agentToolsStatus(report, engine);
  return { word: status.word, tone: status.tone };
}
