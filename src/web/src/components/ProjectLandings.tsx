import { useMemo, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import {
  candidateBranchName,
  currentPlanSteps,
  inlineLandingCopy,
  projectLandedQuery,
  shortSha,
} from '../lib/landingPolicy';
import { streamPoll } from '../lib/listBudget';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { CandidateReceiptCard, candidateEvidenceItems, useEvidenceImages } from './CandidateReceiptCard';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { ImagePreview } from './ui/ImagePreview';
import './LandingPolicy.css';

/** The most the server sends in one answer (`listLandings`). */
const LANDINGS_LIMIT = 50;
const LIST_PAGE = 10;
const MAX_PICTURES = 3;
const MAX_LINES = 5;

/** The project's landings on main, newest landing first (the server orders them by submission). */
function useLanded(projectId: string): ProjectLandingCandidateDto[] {
  const { data } = useQuery({ ...projectLandedQuery(projectId), refetchInterval: streamPoll(30_000) });
  return useMemo(
    () => [...(data?.candidates ?? [])].sort((a, b) =>
      Date.parse(b.settledAt ?? b.createdAt) - Date.parse(a.settledAt ?? a.createdAt)),
    [data],
  );
}

/** `coverOnly` loads one picture, for a row that draws one. */
function useLandedFacts(candidate: ProjectLandingCandidateDto, coverOnly = false) {
  const { t, resolved } = useLocale();
  const steps = currentPlanSteps(candidate);
  const passed = steps.filter((s) => s.status === 'PASSED' || s.status === 'REUSED' || s.status === 'FAST_CARRIED');
  const items = useMemo(() => {
    const all = candidateEvidenceItems(candidate, () => false, t);
    return coverOnly && candidate.evidencePictures ? all.slice(0, 1).map((item) => ({ ...item, fileIds: item.fileIds.slice(0, 1) })) : all;
  }, [candidate, coverOnly, t]);
  const { cards, settled } = useEvidenceImages(items);
  return {
    title: t('projects.landedTasksOn', {
      count: Math.max(1, candidate.sourceTaskIds.length || candidate.sourceCommits.length),
      branch: candidateBranchName(candidate),
    }),
    time: decisionReceiptTime(candidate.settledAt ?? candidate.createdAt, undefined, dateLocales(resolved)),
    sha: shortSha(candidate.landedSha),
    checks: steps.length > 0
      ? t('projects.landedChecksPassed', { passed: String(passed.length), total: String(steps.length) })
      : null,
    passedNames: passed.map((s) => s.name),
    pictures: cards.flatMap(({ item, images }) => images.map((image) => ({ ...image, caption: item.caption ?? '' }))),
    settled,
  };
}

function LandingDetails({ candidate, projectId, open, onClose }: {
  candidate: ProjectLandingCandidateDto;
  projectId: string;
  open: boolean;
  onClose: () => void;
}): JSX.Element {
  const { t } = useLocale();
  return (
    <Dialog open={open} onClose={onClose} title={inlineLandingCopy(t).LANDING_DETAILS} width={760} className="candidate-details-dialog">
      <CandidateReceiptCard candidate={candidate} projectId={projectId} variant="window" details onLeave={onClose} />
    </Dialog>
  );
}

function Lines({ names, className }: { names: readonly string[]; className: string }): JSX.Element | null {
  const { t } = useLocale();
  if (names.length === 0) return null;
  return (
    <ul className={className}>
      {names.slice(0, MAX_LINES).map((name, at) => <li key={at}>{name}</li>)}
      {names.length > MAX_LINES
        ? <li className="is-more">{t('projects.landedMore', { count: String(names.length - MAX_LINES) })}</li>
        : null}
    </ul>
  );
}

function LatestLanding({ candidate, projectId }: { candidate: ProjectLandingCandidateDto; projectId: string }): JSX.Element {
  const { t } = useLocale();
  const facts = useLandedFacts(candidate);
  const [preview, setPreview] = useState<number | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { pictures } = facts;
  const hidden = pictures.length - MAX_PICTURES;
  const nameOf = (at: number) => pictures[at]!.name || pictures[at]!.caption || t('projects.landingCardScreenshot');
  return (
    <section className="latest-landing" data-latest-landing={candidate.id}>
      <div className="latest-landing-when">{t('projects.landedLatest', { time: facts.time })}</div>
      <h3 className="latest-landing-title">{facts.title}</h3>
      <Lines names={candidate.sourceTaskTitles ?? []} className="latest-landing-tasks" />
      {pictures.length > 0 ? (
        <div className="latest-landing-pictures">
          {pictures.slice(0, MAX_PICTURES).map((picture, at) => (
            <button
              key={picture.url}
              type="button"
              className="latest-landing-picture"
              aria-label={t('projects.landedEnlarge', { name: nameOf(at) })}
              onClick={() => setPreview(at)}
            >
              <span className="latest-landing-frame">
                <img src={picture.url} alt="" />
                {at === MAX_PICTURES - 1 && hidden > 0 ? <span className="latest-landing-hidden">{`+${hidden}`}</span> : null}
              </span>
              {picture.name ? <span className="candidate-evidence-name">{picture.name}</span> : null}
              {/* Images of one check share its summary: said once, under the first of them. */}
              {picture.caption && picture.caption !== pictures[at - 1]?.caption
                ? <span className="candidate-evidence-caption" title={picture.caption}>{picture.caption}</span>
                : null}
            </button>
          ))}
        </div>
      ) : facts.settled ? (
        <Lines names={facts.passedNames} className="latest-landing-checks" />
      ) : null}
      <div className="latest-landing-foot">
        {facts.checks ? <span>{facts.checks}</span> : null}
        {facts.sha ? <code>{facts.sha}</code> : null}
        <button type="button" className="candidate-link-btn" onClick={() => setDetailsOpen(true)}>
          {t('projects.landedDetails')}
        </button>
      </div>
      {preview !== null && pictures[preview] ? (
        <ImagePreview
          open
          onClose={() => setPreview(null)}
          current={preview}
          onCurrentChange={setPreview}
          group={pictures.length > 1}
          items={pictures.map((picture, at) => ({ src: picture.url, alt: nameOf(at) }))}
          caption={pictures[preview].caption || nameOf(preview)}
        />
      ) : null}
      <LandingDetails candidate={candidate} projectId={projectId} open={detailsOpen} onClose={() => setDetailsOpen(false)} />
    </section>
  );
}

/** The newest landing on main, kept on the project page until a newer one lands (docs/mocks/landed-result-return). */
export function ProjectLatestLanding({ projectId }: { projectId: string }): JSX.Element | null {
  const latest = useLanded(projectId)[0];
  return latest ? <LatestLanding key={latest.id} candidate={latest} projectId={projectId} /> : null;
}

function LandingRow({ candidate, projectId }: { candidate: ProjectLandingCandidateDto; projectId: string }): JSX.Element {
  const { t } = useLocale();
  const facts = useLandedFacts(candidate, true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const cover = facts.pictures[0];
  return (
    <li className="landings-row" data-landing-row={candidate.id}>
      {cover ? <img className="landings-cover" src={cover.url} alt="" /> : <span className="landings-cover" aria-hidden="true" />}
      <div className="landings-text">
        <strong>{facts.title}</strong>
        {candidate.sourceTaskTitles?.length ? <span className="landings-tasks">{candidate.sourceTaskTitles.join(' · ')}</span> : null}
        <span className="landings-facts">{[facts.time, facts.sha, facts.checks].filter(Boolean).join(' · ')}</span>
      </div>
      <button type="button" className="candidate-link-btn" onClick={() => setDetailsOpen(true)}>{t('projects.landedDetails')}</button>
      <LandingDetails candidate={candidate} projectId={projectId} open={detailsOpen} onClose={() => setDetailsOpen(false)} />
    </li>
  );
}

/** "Landings · N" among the page's details, and the list it opens. Draws nothing before the first landing. */
export function ProjectLandingsButton({ projectId }: { projectId: string }): JSX.Element | null {
  const { t } = useLocale();
  const landed = useLanded(projectId);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(LIST_PAGE);
  if (landed.length === 0) return null;
  return (
    <>
      <button type="button" onClick={() => { setShown(LIST_PAGE); setOpen(true); }}>
        {t('projects.landedLandingsCount', { count: landed.length >= LANDINGS_LIMIT ? `${LANDINGS_LIMIT}+` : String(landed.length) })}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t('projects.landedLandings')} width={760}>
        <ul className="landings-list">
          {landed.slice(0, shown).map((candidate) => <LandingRow key={candidate.id} candidate={candidate} projectId={projectId} />)}
        </ul>
        {landed.length > shown ? (
          <Button size="small" onClick={() => setShown((n) => n + LIST_PAGE)}>{t('projects.landedShowMore')}</Button>
        ) : null}
      </Dialog>
    </>
  );
}
