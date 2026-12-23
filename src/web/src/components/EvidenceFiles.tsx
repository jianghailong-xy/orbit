import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  DownloadOutlined,
  PushpinFilled,
  PushpinOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { fetchAttachmentObjectUrl, setAttachmentPinned } from '../api';
import {
  EVIDENCE_REPORT_NAMES_SHOWN,
  evidenceExpiryDate,
  evidenceFileCanPin,
  evidenceFileDownloadName,
  evidenceFileFacts,
  evidenceFileGroups,
  evidenceFileIsGone,
  evidenceFileIsPinned,
  evidenceFileKeep,
  evidenceFileKind,
  evidenceFileName,
  evidenceFilePosition,
  evidenceFileSaveName,
  evidenceFileWithPin,
  evidenceFilesAllGone,
  evidenceFilesCount,
  evidenceFilesHeadline,
  evidenceFilesMore,
  evidenceFilesOnCard,
  evidenceFilesShowing,
  evidenceReportFacts,
  evidenceReportCounts,
  evidenceReportFormat,
  evidenceReportList,
  evidenceReportNamesMore,
  evidenceReportTitle,
  evidenceRevisionLine,
  evidenceTestReports,
  isEvidencePicture,
  type EvidenceFile,
  type EvidenceFileCitation,
  type EvidenceFileList,
  type EvidenceFilePage,
  type EvidenceTestReport,
} from '../lib/evidenceFiles';
import { evidenceFilesKey, evidenceFilesQuery } from '../lib/queries';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { useToast } from '../lib/toast';
import { useIsMobile } from '../lib/useMediaQuery';
import { saveUserFile } from '../lib/userFile';
import { refreshCardKeys } from './CardHotkey';
// Read at render, like every card's use of it, so it does not matter which module a bundle enters first.
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Drawer } from './ui/Drawer';
import { ImagePreview } from './ui/ImagePreview';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import './EvidenceFiles.css';

/**
 * What a version of evidence cites, on its card (docs/drive-design.md §2.6): the file area under
 * the standard, the Evidence files page it opens, and the viewer a thumbnail opens.
 *
 * ONLY A RASTER IMAGE IS EVER DRAWN
 * ---------------------------------
 * Every byte here was written by whoever submitted the evidence. `isEvidencePicture` is the one test
 * for what becomes an `<img>`, and everything else, SVG and HTML included, is a tile that saves the
 * file (`saveUserFile`). Nothing here opens a file, and no object URL is made outside `lib/userFile`.
 *
 * WHAT OUTLIVES THE BYTES
 * -----------------------
 * The list and the summaries are read from rows, so an expired file keeps its name, its size, its
 * sha256 and its report here. Only its picture goes.
 */

interface FileUrls {
  urls: ReadonlyMap<string, string>;
  /** The files whose bytes did not come back, or did not draw. */
  failed: ReadonlySet<string>;
  read: (id: string) => void;
  fail: (id: string) => void;
}

/**
 * The object URLs one surface has drawn, each read once and let go with the surface: the card holds
 * its four, and the page holds what was scrolled to for as long as it is open. The route is
 * bearer-guarded, so an `<img src>` pointed straight at it would 401.
 */
function useFileUrls(): FileUrls {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const asked = useRef(new Set<string>());
  const held = useRef(new Set<string>());
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      for (const url of held.current) URL.revokeObjectURL(url);
      held.current.clear();
      asked.current.clear();
    };
  }, []);
  const fail = useCallback((id: string): void => setFailed((previous) => new Set(previous).add(id)), []);
  const read = useCallback((id: string): void => {
    if (asked.current.has(id)) return;
    asked.current.add(id);
    fetchAttachmentObjectUrl(id).then((url) => {
      // The surface may have gone while the bytes were on their way.
      if (!live.current) {
        URL.revokeObjectURL(url);
        return;
      }
      held.current.add(url);
      setUrls((previous) => new Map(previous).set(id, url));
    }, () => fail(id));
  }, [fail]);
  return { urls, failed, read, fail };
}

/** Whether an element has been on screen. Where nothing can tell, it has: the picture is just read early. */
function useSeen(element: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !element.current) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setSeen(true);
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, seen]);
  return seen;
}

interface FilePins {
  /** The files with a press on its way. */
  pinning: ReadonlySet<string>;
  press: (file: EvidenceFile) => void;
}

/**
 * A press of a file's pin, and what comes back of it. A file can be cited by several versions of its task, so the answer goes
 * into every list read of that task. Told the bytes have gone since the list was read, the file stops offering a pin.
 */
function useFilePins(taskId: string): FilePins {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const [pinning, setPinning] = useState<ReadonlySet<string>>(() => new Set());
  const change = (id: string, update: (file: EvidenceFile) => EvidenceFile): void => {
    qc.setQueriesData<InfiniteData<EvidenceFilePage>>({ queryKey: evidenceFilesKey(taskId) }, (read) => read && {
      ...read,
      pages: read.pages.map((page) => ({
        ...page,
        files: page.files.map((file) => (file.id === id ? update(file) : file)),
      })),
    });
  };
  const press = (file: EvidenceFile): void => {
    const pin = !evidenceFileIsPinned(file);
    setPinning((previous) => new Set(previous).add(file.id));
    setAttachmentPinned(file.id, pin)
      .then(
        (answer) => change(file.id, (each) => evidenceFileWithPin(each, answer)),
        (error: Error & { status?: number }) => {
          if (error.status === 410) change(file.id, (each) => ({ ...each, pinnable: false }));
          toast.error(pin ? t('projects.evidenceFilePinFailed') : t('projects.evidenceFileUnpinFailed'), error.message);
        },
      )
      .finally(() => setPinning((previous) => {
        const next = new Set(previous);
        next.delete(file.id);
        return next;
      }));
  };
  return { pinning, press };
}

/** What fills a tile: the picture, the grey that takes its place once it has expired, or the file's kind. */
function TileFace({ file, files }: { file: EvidenceFile; files: FileUrls }): JSX.Element {
  const { t, resolved } = useLocale();
  if (evidenceFileIsGone(file)) {
    return (
      <span className="evidence-tile-expired">
        {t('projects.evidenceFileExpired')}
        {file.expiredAt === null ? null : (
          <>
            <br />
            {evidenceExpiryDate(file.expiredAt, undefined, resolved)}
          </>
        )}
      </span>
    );
  }
  if (!isEvidencePicture(file) || files.failed.has(file.id)) {
    return <span className="evidence-tile-kind">{evidenceFileKind(file, t)}</span>;
  }
  const url = files.urls.get(file.id);
  return url
    ? <img className="evidence-tile-img" src={url} alt="" onError={() => files.fail(file.id)} />
    : <span className="evidence-tile-empty" />;
}

function ReportMark({ report, quiet }: { report: EvidenceTestReport; quiet: boolean }): JSX.Element {
  return report.failed > 0
    ? <CloseCircleFilled className="evidence-report-mark is-failed" aria-hidden />
    : <CheckCircleFilled className={`evidence-report-mark${quiet ? ' is-quiet' : ' is-passed'}`} aria-hidden />;
}

/** The report's line on the card, with the failed cases it can name. The page has the rest. */
function ReportLine({ report, quiet }: { report: EvidenceTestReport; quiet: boolean }): JSX.Element {
  const { t } = useLocale();
  const names = report.failedNames.slice(0, EVIDENCE_REPORT_NAMES_SHOWN);
  const rest = report.failed - names.length;
  return (
    <span className="evidence-report-line">
      <ReportMark report={report} quiet={quiet} />
      <span className="evidence-report-text">
        <b>{evidenceReportFormat(report)}</b>
        {` · ${evidenceReportCounts(report, t)}`}
      </span>
      {names.map((name, k) => (
        <Tooltip key={k} content={name} truncatedOnly>
          <span className="evidence-report-name">{name}</span>
        </Tooltip>
      ))}
      {names.length > 0 && rest > 0 ? (
        <span className="evidence-report-name">{evidenceReportNamesMore(rest, t)}</span>
      ) : null}
    </span>
  );
}

/**
 * The file area: a heading, up to four thumbnails and what a report said. One button, because what it
 * does is one thing: a thumbnail opens the viewer on the page, where the whole set can be paged.
 */
export function EvidenceFilesArea({ taskId, revision, citations }: {
  taskId: string;
  revision: string;
  citations: readonly EvidenceFileCitation[];
}): JSX.Element {
  const { t, resolved } = useLocale();
  const [open, setOpen] = useState(false);
  const read = useInfiniteQuery(evidenceFilesQuery(taskId, revision));
  const pages = read.data?.pages ?? [];
  const list: EvidenceFileList | null = pages[0]
    ? { ...pages[0], files: pages.flatMap((page) => page.files), nextOffset: pages.at(-1)!.nextOffset }
    : null;
  const reports = evidenceTestReports(citations);
  const urls = useFileUrls();
  const { read: readUrl } = urls;
  const onCard = list ? evidenceFilesOnCard(list) : { shown: [], rest: 0 };
  const pictures = onCard.shown.filter(isEvidencePicture).map((file) => file.id).join();
  useEffect(() => {
    if (pictures !== '') pictures.split(',').forEach(readUrl);
  }, [pictures, readUrl]);
  const quiet = list !== null && evidenceFilesAllGone(list);
  return (
    <div className="evidence-files">
      <button
        type="button"
        className="evidence-files-open"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className="evidence-files-head">{list ? evidenceFilesHeadline(list, undefined, t, resolved) : t('projects.evidenceFilesHeading')}</span>
        {list ? (
          <span className="evidence-files-row">
            {onCard.shown.map((file) => (
              <Tooltip key={file.id} content={evidenceFileName(file)} delay={TEXT_TOOLTIP_DELAY_MS}>
                <span aria-label={isEvidencePicture(file) && !urls.failed.has(file.id) ? evidenceFileName(file) : undefined} className="evidence-tile">
                  <TileFace file={file} files={urls} />
                </span>
              </Tooltip>
            ))}
            {onCard.rest > 0 ? (
              <span className="evidence-tile evidence-tile-more">{evidenceFilesMore(onCard.rest)}</span>
            ) : null}
          </span>
        ) : (
          <span className="evidence-files-quiet">{read.isError ? t('projects.evidenceFilesUnread') : t('projects.evidenceReading')}</span>
        )}
        {reports.map((report, k) => <ReportLine key={k} report={report} quiet={quiet} />)}
      </button>
      <EvidenceFilesSheet
        open={open}
        onClose={() => setOpen(false)}
        taskId={taskId}
        revision={revision}
        list={list}
        unread={read.isError}
        reports={reports}
        quiet={quiet}
        fetchingMore={read.isFetchingNextPage}
        onMore={() => void read.fetchNextPage()}
      />
    </div>
  );
}

interface EvidenceFilesPageProps {
  taskId: string;
  revision: string;
  /** Null until the list is read. */
  list: EvidenceFileList | null;
  unread: boolean;
  reports: EvidenceTestReport[];
  quiet: boolean;
  fetchingMore: boolean;
  /** Read the list's next page. */
  onMore: () => void;
}

/** A sheet from the bottom on a narrow screen and a dialog on a wide one, as the start card opens. */
function EvidenceFilesSheet({ open, onClose, ...page }: EvidenceFilesPageProps & {
  open: boolean;
  onClose: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const narrow = useIsMobile();
  // Drawn only while the sheet is (the overlay mounts nothing closed), so its pictures go with it.
  const body = <EvidenceFilesPage {...page} />;
  return narrow ? (
    <Drawer open={open} onClose={onClose} title={t('projects.evidenceFilesTitle')} placement="bottom" height="92%"
      className="evidence-files-sheet">
      {body}
    </Drawer>
  ) : (
    <Dialog open={open} onClose={onClose} title={t('projects.evidenceFilesTitle')} width={720} className="evidence-files-dialog">
      {body}
    </Dialog>
  );
}

/** One report at the top of the page, opening into the cases it failed and skipped. */
function ReportBlock({ report, quiet }: { report: EvidenceTestReport; quiet: boolean }): JSX.Element {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const lists = [
    { word: t('projects.evidenceReportFailed'), count: report.failed, names: report.failedNames },
    { word: t('projects.evidenceReportSkipped'), count: report.skipped, names: report.skippedNames },
  ].filter((list) => list.count > 0);
  const head = (
    <>
      <ReportMark report={report} quiet={quiet} />
      <span className="evidence-report-title">{evidenceReportTitle(report, t)}</span>
      {lists.length > 0 ? (
        <RightOutlined className={`evidence-report-caret${open ? ' is-open' : ''}`} aria-hidden />
      ) : null}
      <span className="evidence-report-facts">{evidenceReportFacts(report, t)}</span>
    </>
  );
  return (
    <div className="evidence-report">
      {lists.length > 0 ? (
        <button type="button" className="evidence-report-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          {head}
        </button>
      ) : (
        <div className="evidence-report-head">{head}</div>
      )}
      {open ? lists.map(({ word, count, names }) => (
        <div key={word} className="evidence-report-list">
          <div className="evidence-report-list-head">{evidenceReportList(word, count)}</div>
          <ul>
            {names.map((name, k) => <li key={k}>{name}</li>)}
          </ul>
          {/* The server keeps twenty names of each: the count is the whole of it. */}
          {count > names.length ? (
            <div className="evidence-report-list-more">{evidenceReportNamesMore(count - names.length, t)}</div>
          ) : null}
        </div>
      )) : null}
    </div>
  );
}

/** A file's pin on a tile. A tile holding one of these has no viewer to pin it from. */
function PinButton({ file, pins }: { file: EvidenceFile; pins: FilePins }): JSX.Element {
  const { t } = useLocale();
  const pinned = evidenceFileIsPinned(file);
  const label = pinned ? t('projects.evidenceFileUnpin') : t('projects.evidenceFilePin');
  return (
    <Tooltip content={label}>
      <button
        type="button"
        className={`evidence-tile-pin${pinned ? ' is-pinned' : ''}`}
        aria-label={label}
        aria-pressed={pinned}
        disabled={pins.pinning.has(file.id)}
        onClick={() => pins.press(file)}
      >
        {pinned ? <PushpinFilled aria-hidden /> : <PushpinOutlined aria-hidden />}
      </button>
    </Tooltip>
  );
}

/** A tile on the page. A picture opens the viewer and any other file with bytes is saved, because neither
 *  an SVG nor a page may be opened. An expired one does neither, and says what it was.
 *
 *  A picture is pinned from the viewer, so here it only says that it is. Everything else has no viewer: its
 *  pin is on the tile, as long as the server offers one. */
function PageTile({ file, files, pins, onView, onSave }: {
  file: EvidenceFile;
  files: FileUrls;
  pins: FilePins;
  onView: (file: EvidenceFile, event: ReactMouseEvent<HTMLElement>) => void;
  onSave: (file: EvidenceFile) => void;
}): JSX.Element {
  const { t, resolved } = useLocale();
  const tile = useRef<HTMLDivElement>(null);
  const seen = useSeen(tile);
  const { read } = files;
  const picture = isEvidencePicture(file) && !files.failed.has(file.id);
  useEffect(() => {
    if (seen && picture) read(file.id);
  }, [seen, picture, read, file.id]);
  const name = evidenceFileName(file);
  const face = <TileFace file={file} files={files} />;
  const keep = evidenceFileKeep(file, undefined, t, resolved);
  return (
    <div ref={tile} className="evidence-page-tile">
      {evidenceFileIsGone(file) ? (
        <div className="evidence-tile">{face}</div>
      ) : (
        <Tooltip content={picture ? name : evidenceFileDownloadName(name, t)}>
          <button
            type="button"
            className="evidence-tile evidence-tile-press"
            aria-label={picture ? name : evidenceFileDownloadName(name, t)}
            onClick={(event) => (picture ? onView(file, event) : onSave(file))}
          >
            {face}
          </button>
        </Tooltip>
      )}
      {picture ? null : evidenceFileCanPin(file) ? <PinButton file={file} pins={pins} /> : null}
      {picture && evidenceFileIsPinned(file) ? (
        <Tooltip content={t('projects.evidenceFilePinned')} delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="evidence-tile-pin is-pinned" role="img" aria-label={t('projects.evidenceFilePinned')}>
            <PushpinFilled aria-hidden />
          </span>
        </Tooltip>
      ) : null}
      {picture ? null : (
        <div className="evidence-tile-caption">
          <Tooltip content={name} delay={TEXT_TOOLTIP_DELAY_MS}>
            <div className="evidence-tile-name">{evidenceFileSaveName(file)}</div>
          </Tooltip>
          <div className="evidence-tile-facts">{evidenceFileFacts(file)}</div>
          {keep === null ? null : <div className="evidence-tile-facts">{keep}</div>}
        </div>
      )}
    </div>
  );
}

/**
 * The page: which version and how much of it, what its reports said, and every file by the folder it
 * was uploaded in.
 *
 * `review-card-content` with `data-review-open` is what suspends the cards behind it (`CardHotkey.ts`).
 * Focus can rest on this page's popup, and a bare Enter there would otherwise reach the card it was
 * opened from and press `Confirm done`.
 */
function EvidenceFilesPage({ taskId, revision, list, unread, reports, quiet, fetchingMore, onMore }: EvidenceFilesPageProps): JSX.Element {
  const { t, resolved } = useLocale();
  const urls = useFileUrls();
  const toast = useToast();
  const pins = useFilePins(taskId);
  const [viewing, setViewing] = useState<{ id: string; origin: { x: number; y: number } } | null>(null);
  const suspendKeys = useCallback(() => {
    refreshCardKeys();
    // Tell cards again after this element leaves the document.
    return () => queueMicrotask(refreshCardKeys);
  }, []);
  const groups = evidenceFileGroups(list?.files ?? [], t);
  const pictures = groups
    .flatMap((group) => group.files)
    .filter((file) => isEvidencePicture(file) && !urls.failed.has(file.id));
  // A picture that will not draw leaves the set while it is shown: the viewer closes rather than show nothing.
  const shown = pictures.find((file) => file.id === viewing?.id);
  const save = (file: EvidenceFile): void => {
    fetchAttachmentObjectUrl(file.id)
      .then((url) => saveUserFile(url, evidenceFileSaveName(file)))
      .catch((error: Error) => toast.error(t('projects.evidenceFileDownloadFailed'), error.message));
  };
  const view = (file: EvidenceFile, event: ReactMouseEvent<HTMLElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    setViewing({ id: file.id, origin: { x: box.left + box.width / 2, y: box.top + box.height / 2 } });
  };
  return (
    <div ref={suspendKeys} className="review-card-content evidence-files-page" data-review-open="true">
      <div className="evidence-files-version">
        <span>{evidenceRevisionLine(revision, t)}{list ? ` · ${decisionReceiptTime(list.submittedAt, undefined, dateLocales(resolved))}` : ''}</span>
        {list ? <span>{evidenceFilesCount(list, t)}</span> : null}
      </div>
      {reports.map((report, k) => <ReportBlock key={k} report={report} quiet={quiet} />)}
      {list ? null : (
        <div className="evidence-files-quiet">{unread ? t('projects.evidenceFilesUnread') : t('projects.evidenceReading')}</div>
      )}
      {groups.map((group) => (
        <section key={group.name} className="evidence-files-group">
          <h3 className="evidence-files-group-head">
            {group.name} <span>{group.files.length}</span>
          </h3>
          <div className="evidence-files-grid">
            {group.files.map((file) => (
              <PageTile key={file.id} file={file} files={urls} pins={pins} onView={view} onSave={save} />
            ))}
          </div>
        </section>
      ))}
      {list?.nextOffset != null ? (
        <div className="evidence-files-showing">
          <span>{evidenceFilesShowing(list.files.length, list.fileCount, t)}</span>
          <Button size="small" loading={fetchingMore} onClick={onMore}>{t('projects.evidenceFilesShowMore')}</Button>
        </div>
      ) : null}
      {viewing && shown ? (
        <EvidenceFileViewer
          pictures={pictures}
          file={shown}
          origin={viewing.origin}
          urls={urls}
          onView={(file) => setViewing({ ...viewing, id: file.id })}
          onClose={() => setViewing(null)}
          onSave={save}
          pins={pins}
        />
      ) : null}
    </div>
  );
}

/** The shown picture's own size, for a file the server has none for: a folder's rows do not record it. */
function usePictureSize(file: EvidenceFile, url: string | undefined): { width: number | null; height: number | null } {
  const [decoded, setDecoded] = useState<{ url: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!url || file.width) return undefined;
    const image = new Image();
    image.onload = () => setDecoded({ url, width: image.naturalWidth, height: image.naturalHeight });
    image.src = url;
    return () => {
      image.onload = null;
    };
  }, [url, file.width]);
  if (file.width) return file;
  return decoded && decoded.url === url ? decoded : { width: null, height: null };
}

/** The viewer, paging the pictures in the order the page shows them, and reading ahead one either way. */
function EvidenceFileViewer({ pictures, file, origin, urls, onView, onClose, onSave, pins }: {
  pictures: EvidenceFile[];
  file: EvidenceFile;
  origin: { x: number; y: number };
  urls: FileUrls;
  onView: (file: EvidenceFile) => void;
  onClose: () => void;
  onSave: (file: EvidenceFile) => void;
  pins: FilePins;
}): JSX.Element {
  const { t, resolved } = useLocale();
  const { read } = urls;
  const current = pictures.indexOf(file);
  useEffect(() => {
    for (const each of pictures.slice(Math.max(0, current - 1), current + 2)) read(each.id);
  }, [pictures, current, read]);
  const size = usePictureSize(file, urls.urls.get(file.id));
  const pinned = evidenceFileIsPinned(file);
  const keep = evidenceFileKeep(file, undefined, t, resolved);
  return (
    <ImagePreview
      group
      open
      items={pictures.map((each) => ({ src: urls.urls.get(each.id), alt: evidenceFileName(each) }))}
      current={current}
      onCurrentChange={(index) => onView(pictures[index])}
      onClose={onClose}
      origin={origin}
      position={(position, total) => evidenceFilePosition(position, total, t)}
      caption={(
        <>
          <div className="evidence-viewer-path">{evidenceFileName(file)}</div>
          <div>{evidenceFileFacts(file, size)}</div>
          {keep === null ? null : <div>{keep}</div>}
        </>
      )}
      actions={[
        {
          key: 'download',
          label: t('projects.evidenceFileDownload'),
          icon: <DownloadOutlined aria-hidden />,
          onClick: () => onSave(file),
        },
        ...(evidenceFileCanPin(file) ? [{
          key: 'pin',
          label: pinned ? t('projects.evidenceFileUnpin') : t('projects.evidenceFilePin'),
          icon: pinned ? <PushpinFilled className="evidence-viewer-pinned" aria-hidden /> : <PushpinOutlined aria-hidden />,
          disabled: pins.pinning.has(file.id),
          onClick: () => pins.press(file),
        }] : []),
      ]}
    />
  );
}
