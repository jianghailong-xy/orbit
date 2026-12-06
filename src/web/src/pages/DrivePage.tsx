import { useEffect, useMemo, useRef, useState, type DragEvent, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/common';
import {
  DownloadOutlined,
  DownOutlined,
  EllipsisOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FolderAddOutlined,
  FolderOutlined,
  CloseOutlined,
  Html5Outlined,
  InfoCircleOutlined,
  LinkOutlined,
  LoadingOutlined,
  RightOutlined,
  SearchOutlined,
  UploadOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import Markdown from '../components/Markdown';
import { DriveChatHost, type DriveAgents } from '../components/drive/DriveChatHost';
import { setTitleDragImage } from '../components/SessionListRow';
import { DriveWriterName } from '../components/drive/DriveWriterName';
import { DriveMoveDialog } from '../components/drive/DriveMoveDialog';
import { DriveShareDialog } from '../components/drive/DriveShareDialog';
import { DriveAgentsButton } from '../components/drive/DriveAgentsButton';
import { DrivePendingActions, pendingStatus } from '../components/drive/DrivePendingActions';
import { DriveStoragePill } from '../components/drive/DriveStorage';
import { DriveTrash } from '../components/drive/DriveTrash';
import { Button } from '../components/ui/Button';
import { ImagePreview } from '../components/ui/ImagePreview';
import { Input } from '../components/ui/Input';
import { Menu, type MenuItem } from '../components/ui/Menu';
import { OverlayScope } from '../components/ui/Overlay';
import { Tooltip } from '../components/ui/Tooltip';
import {
  createDriveFolder,
  driveBlob,
  drivePlayUrl,
  downloadDriveFile,
  driveEntryQuery,
  driveFolderQuery,
  driveSearchQuery,
  useSettled,
  driveShareLinksQuery,
  driveVersionsQuery,
  formatSize,
  formatWhen,
  codeLanguage,
  hasPreview,
  isHtml,
  isMarkdown,
  isPdf,
  isText,
  isVideo,
  messageOf,
  moveDriveEntry,
  PDF_PREVIEW_BYTES,
  PICTURE_PREVIEW_BYTES,
  pictureType,
  renameDriveEntry,
  restoreDriveGroup,
  restoreDriveVersion,
  TEXT_PREVIEW_BYTES,
  trashDriveEntry,
  type DriveEntry,
  type DriveShareLink,
} from '../lib/drive';
import { driveDetailsOverlay, type DriveMark } from '../lib/driveChanges';
import { useDriveChanges } from '../lib/useDriveChanges';
import { addUploads, useDriveUploads, type UploadRequest } from '../lib/driveUploads';
import { showToast } from '../lib/toastStore';
import { useToast } from '../lib/toast';
import { userFileUrl } from '../lib/userFile';
import { useColumnWidth } from '../lib/wikiDirectoryWidth';
import './DrivePage.css';

// ── drag and drop ──────────────────────────────────────────────────────────────────────────────

/** What a Drive row carries when dragged: the ids of the rows it moves (the picked ones when it is one of them). */
export const DRIVE_ROWS_DRAG_TYPE = 'application/x-orbit-drive-rows';

interface DroppedFile {
  file: File;
  relativePath: string | null;
}

type FsEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (done: (file: File) => void, failed: (error: unknown) => void) => void;
  createReader?: () => { readEntries: (done: (entries: FsEntry[]) => void, failed: (error: unknown) => void) => void };
};

async function walk(entry: FsEntry, prefix: string, out: DroppedFile[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
    out.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : null });
    return;
  }
  if (!entry.isDirectory || !entry.createReader) return;
  const reader = entry.createReader();
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  // readEntries answers in batches until an empty one.
  for (;;) {
    const batch = await new Promise<FsEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    for (const child of batch) await walk(child, path, out);
  }
}

/** What a drop holds: its files, and the files of its folders with their paths in them (D3). */
async function droppedFiles(data: DataTransfer): Promise<DroppedFile[]> {
  const entries = [...(data.items ?? [])]
    .map((item) => (item.kind === 'file' ? (item.webkitGetAsEntry?.() as FsEntry | null) : null))
    .filter((entry): entry is FsEntry => entry != null);
  if (entries.length === 0) return [...(data.files ?? [])].map((file) => ({ file, relativePath: null }));
  const out: DroppedFile[] = [];
  for (const entry of entries) await walk(entry, '', out);
  return out;
}

let dropSequence = 0;

/** Queue a drop or a pick into `folder`. Each dropped folder is its own drop, so it gets one top folder (choice d). */
function upload(files: DroppedFile[], folder: { id: string; name: string }): void {
  const dropKeys = new Map<string, string>();
  const requests: UploadRequest[] = files.map(({ file, relativePath }) => {
    let dropKey: string | null = null;
    if (relativePath) {
      const top = relativePath.split('/')[0];
      if (!dropKeys.has(top)) dropKeys.set(top, `drop-${Date.now().toString(36)}-${(dropSequence += 1)}`);
      dropKey = dropKeys.get(top)!;
    }
    return { file, parentId: folder.id, parentName: folder.name, relativePath, dropKey };
  });
  addUploads(requests);
}

// ── the tree ───────────────────────────────────────────────────────────────────────────────────

function TreeFolder({
  folder,
  depth,
  current,
  open,
  toggle,
  onOpen,
  onDropFiles,
  onDropRows,
  markOf,
  onShown,
}: {
  folder: { id: string; name: string; root?: boolean };
  depth: number;
  current: string;
  open: ReadonlySet<string>;
  toggle: (id: string) => void;
  onOpen: (id: string | null) => void;
  onDropFiles: (event: DragEvent, folder: { id: string; name: string }) => void;
  /** A row dragged onto this folder: put it here. */
  onDropRows: (event: DragEvent, folder: { id: string; name: string }) => void;
  /** The mark a Drive chat left on a folder, shown once. */
  markOf: (entryId: string) => DriveMark | null;
  onShown: (entryIds: readonly string[]) => void;
}) {
  const mark = folder.root ? null : markOf(folder.id);
  useEffect(() => {
    if (mark) onShown([folder.id]);
  }, [mark, folder.id, onShown]);
  const isOpen = open.has(folder.id);
  const listing = useQuery({ ...driveFolderQuery(folder.root ? null : folder.id), enabled: isOpen });
  const [over, setOver] = useState(false);
  const [dragging, setDragging] = useState(false);
  return (
    <>
      <div
        role="treeitem"
        aria-selected={current === folder.id}
        aria-expanded={isOpen}
        tabIndex={0}
        className={`files-tree-row${current === folder.id ? ' active' : ''}${over ? ' drop-over' : ''}${mark ? ' marked' : ''}${dragging ? ' dragging' : ''}`}
        data-row-focus=""
        style={{ paddingLeft: 6 + depth * 14 }}
        // The root is the drive itself and never moves; every other folder can be dragged onto another.
        draggable={!folder.root || undefined}
        onDragStart={folder.root ? undefined : (event) => {
          event.dataTransfer.setData(DRIVE_ROWS_DRAG_TYPE, JSON.stringify({ ids: [folder.id] }));
          event.dataTransfer.effectAllowed = 'move';
          setTitleDragImage(event.dataTransfer, folder.name);
          setDragging(true);
        }}
        onDragEnd={folder.root ? undefined : () => setDragging(false)}
        onClick={() => onOpen(folder.root ? null : folder.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onOpen(folder.root ? null : folder.id);
        }}
        onDragOver={(event) => {
          const rows = event.dataTransfer.types.includes(DRIVE_ROWS_DRAG_TYPE);
          if (!rows && !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          if (rows) event.dataTransfer.dropEffect = 'move';
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          setOver(false);
          if (event.dataTransfer.types.includes(DRIVE_ROWS_DRAG_TYPE)) onDropRows(event, folder);
          else onDropFiles(event, folder);
        }}
      >
        <button
          type="button"
          className="files-tree-toggle"
          aria-label={isOpen ? `Close ${folder.name}` : `Open ${folder.name}`}
          onClick={(event) => {
            event.stopPropagation();
            toggle(folder.id);
          }}
        >
          {isOpen ? <DownOutlined /> : <RightOutlined />}
        </button>
        <FolderOutlined className="files-folder-icon" aria-hidden="true" />
        <span className="files-tree-name">{folder.name}</span>
        {mark && <span className="files-mark">{mark}</span>}
      </div>
      {isOpen &&
        listing.data?.entries
          .filter((entry) => entry.kind === 'FOLDER')
          .map((child) => (
            <TreeFolder
              key={child.id}
              folder={child}
              depth={depth + 1}
              current={current}
              open={open}
              toggle={toggle}
              onOpen={onOpen}
              onDropFiles={onDropFiles}
              onDropRows={onDropRows}
              markOf={markOf}
              onShown={onShown}
            />
          ))}
    </>
  );
}

// ── the viewer ─────────────────────────────────────────────────────────────────────────────────

function EntryIcon({ entry }: { entry: Pick<DriveEntry, 'kind' | 'name'> }) {
  if (entry.kind === 'FOLDER') return <FolderOutlined className="files-folder-icon" aria-hidden="true" />;
  if (pictureType(entry.name)) return <FileImageOutlined className="files-file-icon picture" aria-hidden="true" />;
  if (isVideo(entry.name)) return <VideoCameraOutlined className="files-file-icon" aria-hidden="true" />;
  if (isMarkdown(entry.name)) return <FileMarkdownOutlined className="files-file-icon" aria-hidden="true" />;
  if (isPdf(entry.name)) return <FilePdfOutlined className="files-file-icon" aria-hidden="true" />;
  if (isHtml(entry.name)) return <Html5Outlined className="files-file-icon" aria-hidden="true" />;
  if (isText(entry.name)) return <FileTextOutlined className="files-file-icon" aria-hidden="true" />;
  return <FileOutlined className="files-file-icon" aria-hidden="true" />;
}

/**
 * A URL for a file's whole bytes labelled as `type` (the content route is login-only, so no `<img src>` or frame can
 * point at it): null while it loads, 'failed' when it could not be read.
 */
function useFileUrl(file: DriveEntry, type: string): string | null | 'failed' {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    let stale = false;
    setUrl(null);
    setFailed(false);
    void driveBlob('entries', file.id)
      .then((blob) => userFileUrl(new Blob([blob], { type })))
      .then((next) => {
        made = next;
        if (stale) URL.revokeObjectURL(next);
        else setUrl(next);
      })
      .catch(() => !stale && setFailed(true));
    return () => {
      stale = true;
      if (made?.startsWith('blob:')) URL.revokeObjectURL(made);
    };
  }, [file.id, type, file.currentVersionId, file.seq]);
  return failed ? 'failed' : url;
}

/** Where a press opened the viewer from, for its opening zoom: the centre of what was pressed, or the middle. */
type ViewerOrigin = { x: number; y: number } | null;

/** Which bytes a picture is: a new version or a rewrite reads it again. */
const pictureKey = (file: DriveEntry) => `${file.id}:${file.currentVersionId}:${file.seq}`;

/**
 * A file the viewer can show: a picture, Markdown, a PDF, a web page, or text or code (board drive-file-viewer 01 ②).
 * A press on one opens it there rather than in the details pane, which is left to files with no preview.
 */
const isViewable = (entry: DriveEntry) => entry.kind === 'FILE' && hasPreview(entry.name);

/** Read as text (Markdown, web pages, text and code) rather than as whole bytes. */
const readsAsText = (file: DriveEntry) => pictureType(file.name) == null && !isPdf(file.name) && !isVideo(file.name);

/**
 * URLs for the viewer's pictures, read as each is shown and one either side ahead of it, so paging does not stop on an
 * empty frame; those that could not be read are in `failed`. All are let go when the viewer closes.
 */
function usePictureUrls(files: readonly DriveEntry[], current: number) {
  const [read, setRead] = useState<{ urls: ReadonlyMap<string, string>; failed: ReadonlySet<string> }>({
    urls: new Map(),
    failed: new Set(),
  });
  const asked = useRef(new Set<string>());
  const made = useRef<string[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const url of made.current) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, []);
  useEffect(() => {
    for (const file of files.slice(Math.max(0, current - 1), current + 2)) {
      const key = pictureKey(file);
      const type = pictureType(file.name);
      if (!type || asked.current.has(key) || file.sizeBytes > PICTURE_PREVIEW_BYTES) continue;
      asked.current.add(key);
      void driveBlob('entries', file.id)
        .then((blob) => userFileUrl(new Blob([blob], { type })))
        .then(
          (url) => {
            made.current.push(url);
            if (!alive.current) {
              if (url.startsWith('blob:')) URL.revokeObjectURL(url);
              return;
            }
            setRead((was) => ({ ...was, urls: new Map(was.urls).set(key, url) }));
          },
          () => alive.current && setRead((was) => ({ ...was, failed: new Set(was.failed).add(key) })),
        );
    }
  }, [files, current]);
  return read;
}

/**
 * The full-window viewer (boards drive-image-preview 01 ③, drive-file-viewer 01 ②③): the transcript's picture viewer,
 * paging the folder's files that have a preview in the list's order. A picture is drawn as the transcript draws one;
 * any other file is a page in its place (DocumentPage). The caption is the file's facts; the pill holds Download,
 * Share link… and Details, which opens the file's details down the viewer's right and keeps them open while paging.
 */
function DriveViewer({
  files,
  file,
  origin,
  onView,
  onClose,
  onShare,
  details,
}: {
  files: readonly DriveEntry[];
  file: DriveEntry;
  origin: ViewerOrigin;
  onView: (file: DriveEntry) => void;
  onClose: () => void;
  onShare: () => void;
  details: (file: DriveEntry) => ReactNode;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const current = files.indexOf(file);
  const { urls, failed } = usePictureUrls(files, current);
  const [showDetails, setShowDetails] = useState(false);
  const picture = pictureType(file.name) != null;
  const tooLarge = picture && file.sizeBytes > PICTURE_PREVIEW_BYTES;
  // The text on either side is read ahead, as the pictures are.
  useEffect(() => {
    for (const near of [files[current - 1], files[current + 1]]) {
      if (near && readsAsText(near)) void client.prefetchQuery(fileTextQuery(near));
    }
  }, [client, files, current]);
  return (
    <ImagePreview
      group
      open
      whole
      items={files.map((each) => ({ src: urls.get(pictureKey(each)), alt: each.name }))}
      current={current}
      onCurrentChange={(index) => onView(files[index]!)}
      onClose={onClose}
      origin={origin}
      stage={picture ? undefined : <DocumentPage key={pictureKey(file)} file={file} />}
      aside={showDetails ? <OverlayScope>{details(file)}</OverlayScope> : undefined}
      caption={
        <div className="files-viewer-caption">
          <div className="files-viewer-name">{file.name}</div>
          <div>
            {formatSize(file.sizeBytes)} · <DriveWriterName writer={file.lastWriter} /> · {formatWhen(file.lastWriter.at)}
          </div>
          {tooLarge ? (
            <div>Too large to preview ({formatSize(file.sizeBytes)}). Download it to open.</div>
          ) : picture && failed.has(pictureKey(file)) ? (
            <div>Couldn't load the picture.</div>
          ) : null}
        </div>
      }
      actions={[
        {
          key: 'download',
          label: 'Download',
          icon: <DownloadOutlined aria-hidden />,
          onClick: () => void download(toast, file.id, file.name),
        },
        { key: 'share', label: 'Share link…', icon: <LinkOutlined aria-hidden />, onClick: onShare },
        {
          key: 'details',
          label: 'Details',
          icon: <InfoCircleOutlined aria-hidden />,
          pressed: showDetails,
          onClick: () => setShowDetails((shown) => !shown),
        },
      ]}
    />
  );
}

/**
 * A file other than a picture, in the viewer's stage: a video, rendered Markdown, the browser's PDF viewer, a web page,
 * or text.
 */
function DocumentPage({ file }: { file: DriveEntry }) {
  if (isVideo(file.name)) return <VideoPage file={file} />;
  if (isMarkdown(file.name)) return <MarkdownPage file={file} />;
  if (isPdf(file.name)) {
    if (file.sizeBytes > PDF_PREVIEW_BYTES) {
      return <DocumentMessage>Too large to preview ({formatSize(file.sizeBytes)}). Download it to open.</DocumentMessage>;
    }
    return <PdfPage file={file} />;
  }
  if (isHtml(file.name)) return <HtmlPage file={file} />;
  return <TextPage file={file} />;
}

/** What stands in a page's place while it loads, or when it can't be shown. */
function DocumentMessage({ children }: { children: ReactNode }) {
  return <div className="files-doc files-doc-message">{children}</div>;
}

/**
 * A video in the browser's own player (board drive-video-player 01 ②), streamed from a play URL in ranges, so no
 * byte of it is read into the page and a seek fetches from where it lands. It loads only its metadata until played.
 * Space plays and pauses wherever focus is in the viewer. One the browser can't decode (an .mkv in Safari) says so,
 * with Download (③).
 */
function VideoPage({ file }: { file: DriveEntry }) {
  const toast = useToast();
  // Kept out of ['drive']: a refresh of Drive after any change would mint a new URL and restart the video.
  const url = useQuery({
    queryKey: ['drive-play-url', file.id, file.currentVersionId, file.seq],
    queryFn: () => drivePlayUrl(file.id),
    staleTime: Infinity,
  });
  const [failure, setFailure] = useState<'unplayable' | 'failed' | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    // The viewer opens with focus on its close button, where Space would press it: here Space is the player's.
    let ours = false;
    const down = (event: KeyboardEvent) => {
      const player = video.current;
      if (event.key !== ' ' || !player) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target === player || target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      ours = true;
      if (event.repeat) return;
      if (player.paused) void player.play().catch(() => {});
      else player.pause();
    };
    const up = (event: KeyboardEvent) => {
      if (event.key !== ' ' || !ours) return;
      ours = false;
      // A button pressed with Space acts on its keyup.
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, []);
  if (url.isError) return <DocumentMessage>Couldn't load the video.</DocumentMessage>;
  if (!url.data) return <DocumentMessage>Loading video…</DocumentMessage>;
  if (failure) {
    return (
      <div className="files-doc-video">
        <div className="files-video-card" role="alert">
          <h3>{failure === 'unplayable' ? "This browser can't play this video" : "Couldn't load the video"}</h3>
          <p>
            {failure === 'unplayable'
              ? 'Download it to watch it in a player such as VLC or IINA.'
              : 'Try again, or download it to watch it in a player of your own.'}
          </p>
          <div className="files-video-card-actions">
            <Button variant="primary" icon={<DownloadOutlined />} onClick={() => void download(toast, file.id, file.name)}>
              Download ({formatSize(file.sizeBytes)})
            </Button>
            {failure === 'failed' && <Button onClick={() => setFailure(null)}>Try again</Button>}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="files-doc-video">
      <video
        ref={video}
        className="files-video"
        src={url.data}
        controls
        preload="metadata"
        playsInline
        aria-label={file.name}
        onError={(event) => {
          // MediaError: 3 is MEDIA_ERR_DECODE, 4 MEDIA_ERR_SRC_NOT_SUPPORTED; 2, the network, is worth trying again.
          const code = event.currentTarget.error?.code;
          setFailure(code === 3 || code === 4 ? 'unplayable' : 'failed');
        }}
      />
    </div>
  );
}

/** A PDF in the browser's own viewer, in a frame (nginx.conf's frame-src admits the blob: URL). */
function PdfPage({ file }: { file: DriveEntry }) {
  const url = useFileUrl(file, 'application/pdf');
  if (url === 'failed') return <DocumentMessage>Couldn't load the preview.</DocumentMessage>;
  if (!url) return <DocumentMessage>Loading preview…</DocumentMessage>;
  return <iframe className="files-doc files-doc-pdf" src={url} title={file.name} />;
}

/** What a page cut at `TEXT_PREVIEW_BYTES` says at its foot. */
function CutNote({ file }: { file: DriveEntry }) {
  if (file.sizeBytes <= TEXT_PREVIEW_BYTES) return null;
  return (
    <div className="files-doc-note">
      Showing the first {formatSize(TEXT_PREVIEW_BYTES)} of {formatSize(file.sizeBytes)}. Download it to read all of it.
    </div>
  );
}

/** Code longer than this is shown uncoloured: colouring a megabyte would hold the page up for seconds. */
const COLOUR_CHARS = 200_000;

/**
 * Text or code as it is written, with line numbers (board drive-file-viewer 01, Q3 B): code is coloured by its file
 * type with the highlight.js the transcript's code blocks use; plain text, logs and tables are not.
 */
function TextPage({ file }: { file: DriveEntry }) {
  const text = useFileText(file);
  const language = codeLanguage(file.name);
  const coloured = useMemo(
    () =>
      text.data !== undefined && language && text.data.length <= COLOUR_CHARS
        ? hljs.highlight(text.data, { language, ignoreIllegals: true }).value
        : null,
    [text.data, language],
  );
  if (text.isError) return <DocumentMessage>Couldn't load the preview.</DocumentMessage>;
  if (text.data === undefined) return <DocumentMessage>Loading preview…</DocumentMessage>;
  const lines = text.data.replace(/\n$/, '').split('\n').length;
  return (
    <div className="files-doc files-doc-text">
      <div className="files-doc-code">
        <pre className="files-doc-lines" aria-hidden="true">
          {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
        </pre>
        {coloured != null ? (
          // highlight.js escapes the text it is given; what it adds is its own spans.
          <pre className="files-doc-source">
            <code className="hljs" dangerouslySetInnerHTML={{ __html: coloured }} />
          </pre>
        ) : (
          <pre className="files-doc-source">{text.data}</pre>
        )}
      </div>
      <CutNote file={file} />
    </div>
  );
}

/**
 * A web page drawn in a frame with every sandbox permission off: it runs no script, has no origin (so it reaches
 * neither the login nor this page), submits no form and navigates nowhere.
 */
function HtmlPage({ file }: { file: DriveEntry }) {
  const text = useFileText(file);
  if (text.isError) return <DocumentMessage>Couldn't load the preview.</DocumentMessage>;
  if (text.data === undefined) return <DocumentMessage>Loading preview…</DocumentMessage>;
  return (
    <div className="files-doc files-doc-html">
      <iframe sandbox="" srcDoc={text.data} title={file.name} />
      <CutNote file={file} />
    </div>
  );
}

/** The start of a text file: `TEXT_PREVIEW_BYTES` read with a Range. */
const fileTextQuery = (file: DriveEntry) => ({
  queryKey: ['drive', 'preview-text', file.id, file.currentVersionId, file.seq],
  meta: { entities: ['drive'] },
  queryFn: async () => (await driveBlob('entries', file.id, TEXT_PREVIEW_BYTES)).text(),
});
const useFileText = (file: DriveEntry) => useQuery(fileTextQuery(file));

function MarkdownPage({ file }: { file: DriveEntry }) {
  const text = useFileText(file);
  if (text.isError) return <DocumentMessage>Couldn't load the preview.</DocumentMessage>;
  if (text.data === undefined) return <DocumentMessage>Loading preview…</DocumentMessage>;
  return (
    <div className="files-doc files-doc-markdown">
      <div className="markdown-body">
        <Markdown remarkPlugins={[remarkGfm]}>{text.data}</Markdown>
      </div>
      <CutNote file={file} />
    </div>
  );
}

/** Download a file (or one version) through the browser's own download; a failure is said in a toast. */
async function download(toast: ReturnType<typeof useToast>, fileId: string, name: string, versionId?: string): Promise<void> {
  try {
    await downloadDriveFile(fileId, versionId);
  } catch (error) {
    toast.error(`Couldn't download ${name}`, messageOf(error));
  }
}

/** A file's replaced versions, each restorable as the current one or as a copy (board choice c). */
function EarlierVersions({ file }: { file: DriveEntry }) {
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const versions = useQuery(driveVersionsQuery(file.id));
  const earlier = (versions.data?.versions ?? []).filter((v) => !v.current);
  const restore = async (versionId: string, as: 'CURRENT' | 'COPY') => {
    try {
      const entry = await restoreDriveVersion(versionId, as);
      await client.invalidateQueries({ queryKey: ['drive'] });
      toast.success(as === 'CURRENT' ? 'Restored as the current version' : 'Restored as a copy', entry.name);
    } catch (error) {
      toast.error("Couldn't restore the version", messageOf(error));
    }
  };
  if (earlier.length === 0) return <dd>None</dd>;
  return (
    <dd>
      <button type="button" className="files-link-button" onClick={() => setOpen((o) => !o)}>
        {earlier.length} in Trash
      </button>
      {open && (
        <ul className="files-versions">
          {earlier.map((version) => (
            <li key={version.id}>
              <div>
                {formatWhen(version.createdAt)} · {formatSize(version.sizeBytes)} · <DriveWriterName writer={version.writer} />
              </div>
              <div className="files-version-actions">
                <Button size="small" onClick={() => void restore(version.id, 'CURRENT')}>
                  Restore as current
                </Button>
                <Button size="small" onClick={() => void restore(version.id, 'COPY')}>
                  Restore as a copy
                </Button>
                <Button
                  size="small"
                  variant="text"
                  icon={<DownloadOutlined />}
                  aria-label={`Download the version of ${formatWhen(version.createdAt)}`}
                  onClick={() => void download(toast, file.id, file.name, version.id)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </dd>
  );
}

/**
 * A file's or folder's facts and actions. Beside the list it serves what the viewer can't show, files with no preview
 * and folders; in the viewer (`inViewer`, board drive-file-viewer 01 ③) it is the Details panel, without the Download
 * and Share link… the viewer's pill already holds.
 */
function DetailsPane({
  entry,
  link,
  menu,
  onShare,
  onOpenFolder,
  overlay,
  inViewer = false,
  onClose,
}: {
  entry: DriveEntry;
  link: DriveShareLink | null;
  menu: ReactNode;
  onShare: (moveToCurrent: boolean) => void;
  onOpenFolder: (id: string) => void;
  /** Standing over the list's right (the chat is open in a window under 1760) rather than as a column. */
  overlay: boolean;
  inViewer?: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  useEffect(() => {
    if (!overlay) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) onClose();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [overlay, onClose]);
  const detail = useQuery(driveEntryQuery(entry.id));
  const isFile = entry.kind === 'FILE';
  return (
    <aside className={`files-pane${overlay ? ' is-over' : ''}${inViewer ? ' in-viewer' : ''}`} aria-label={`${entry.name} details`}>
      {overlay && (
        <button type="button" className="files-pane-close" aria-label="Close details" onClick={onClose}>
          <CloseOutlined />
        </button>
      )}
      <h2 className="files-pane-name">{entry.name}</h2>
      <div className="files-pane-kind">
        {isFile ? formatSize(entry.sizeBytes) : 'Folder'}
      </div>
      <dl className="files-pane-facts">
        <dt>Last written</dt>
        <dd>{formatWhen(entry.lastWriter.at)}</dd>
        <dt>By</dt>
        <dd>
          <DriveWriterName writer={entry.lastWriter} />
        </dd>
        <dt>Path</dt>
        <dd className="files-pane-path">{detail.data?.path ? `/Drive${detail.data.path}` : '…'}</dd>
        {isFile && (
          <>
            <dt>Earlier versions</dt>
            <EarlierVersions file={entry} />
          </>
        )}
        {link && (
          <>
            <dt>Shared</dt>
            <dd className="files-pane-shared">
              {link.root.pinnedIsCurrent ? (
                'This version'
              ) : (
                <>
                  An earlier version{' '}
                  <button type="button" className="files-link-button" onClick={() => onShare(true)}>
                    Share this version
                  </button>
                </>
              )}
            </dd>
          </>
        )}
      </dl>
      <div className="files-pane-actions">
        {inViewer ? null : isFile ? (
          <>
            <Button icon={<DownloadOutlined />} onClick={() => void download(toast, entry.id, entry.name)}>
              Download
            </Button>
            <Button variant="primary" icon={<LinkOutlined />} onClick={() => onShare(false)}>
              Share link…
            </Button>
          </>
        ) : (
          <Button onClick={() => onOpenFolder(entry.id)}>Open</Button>
        )}
        {menu}
      </div>
    </aside>
  );
}

// ── the page ───────────────────────────────────────────────────────────────────────────────────

type Dialog =
  | { kind: 'move'; entries: readonly DriveEntry[] }
  | { kind: 'share'; entry: DriveEntry; moveToCurrent: boolean }
  | null;

interface RowContextMenu {
  entries: readonly DriveEntry[];
  x: number;
  y: number;
  fromSearch?: boolean;
}

/** Stagger between consecutive browser downloads in a multi-select batch so rapid navigations aren't dropped. */
const BATCH_DOWNLOAD_DELAY_MS = 150;

/**
 * Drive (board docs/mocks/drive/02-web): the account's drive in a wide window — the folder tree, the list with
 * who last wrote each file, a file with a preview opened full-window, and the details of one without. Trash and earlier versions are reached from in
 * here (board choice a). `/drive/trash` is its Trash. The files view hosts the Drive chat (board drive-chat 01);
 * Trash does not.
 */
export function DrivePage({ view = 'files' }: { view?: 'files' | 'trash' }) {
  if (view === 'trash') return <DriveTrash />;
  return <DriveBrowser />;
}

/** The window's width, kept as it is resized. */
function useWindowWidth(): number {
  const read = () => (typeof window === 'undefined' ? 1440 : window.innerWidth);
  const [width, setWidth] = useState(read);
  useEffect(() => {
    const onResize = () => setWidth(read());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function DriveBrowser() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const folderId = params.get('folder');
  const selectedId = params.get('file');
  const listing = useQuery(driveFolderQuery(folderId));
  const links = useQuery(driveShareLinksQuery());
  const { uploads, completed } = useDriveUploads();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  // The file open in the full-window viewer, and where the press that opened it was.
  const [viewing, setViewing] = useState<{ id: string; origin: ViewerOrigin } | null>(null);
  const [search, setSearch] = useState('');
  const [dropOver, setDropOver] = useState(false);
  // The rows a drag carries (they dim in place), and the folder row under the pointer that would take the drop.
  const [draggingIds, setDraggingIds] = useState<readonly string[]>([]);
  const [rowTarget, setRowTarget] = useState<string | null>(null);
  // The rows picked with ⌘/Ctrl and Shift (board drive-chat 01 ③), and where a Shift range starts.
  const [picked, setPicked] = useState<readonly string[]>([]);
  const anchor = useRef<string | null>(null);
  // File ids currently minting a download link, so repeat clicks are ignored and their row shows a spinner.
  const [downloadingIds, setDownloadingIds] = useState<ReadonlySet<string>>(() => new Set());
  const downloadingRef = useRef(new Set<string>());
  // Right-click context menu anchored at the pointer (docs/mocks/drive-list-download/01-board.png frame 2).
  const [contextMenu, setContextMenu] = useState<RowContextMenu | null>(null);
  useEffect(() => {
    setPicked([]);
    setViewing(null);
    setContextMenu(null);
  }, [folderId]);
  const changes = useDriveChanges();
  const picker = useRef<HTMLInputElement>(null);
  // Where a row menu puts focus when it closes: the name field after Rename, so the menu's own return to its ⋯ does
  // not blur the field away; otherwise (null) the ⋯ it opened from.
  const renameInput = useRef<HTMLInputElement>(null);
  const folder = listing.data?.folder ?? null;
  const rootId = useQuery(driveFolderQuery(null)).data?.folder.id ?? null;
  const here = useQuery(driveEntryQuery(folder && folder.parentId ? folder.id : null));

  // A press anywhere but the name field leaves the name as it was (Escape does too; Enter keeps the new one). Not on blur:
  // the menu Rename was picked from moves focus as it closes.
  const renamingId = renaming?.id ?? null;
  useEffect(() => {
    if (!renamingId) return;
    // Focus the field once the menu has closed and put focus where it puts it.
    const timer = setTimeout(() => renameInput.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [renamingId]);
  useEffect(() => {
    if (!renaming) return;
    const away = (event: MouseEvent) => {
      if (!renameInput.current?.contains(event.target as Node)) setRenaming(null);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [renaming]);

  // The root opens with the drive, and the open folder opens in the tree to show what is in it.
  const folderShown = folder?.id ?? null;
  useEffect(() => {
    const shown = [rootId, folderShown].filter((id): id is string => id != null);
    setOpen((was) => (shown.every((id) => was.has(id)) ? was : new Set([...was, ...shown])));
  }, [rootId, folderShown]);

  // A finished upload is in the folder now.
  const seenCompleted = useRef(completed);
  useEffect(() => {
    if (completed === seenCompleted.current) return;
    seenCompleted.current = completed;
    void client.invalidateQueries({ queryKey: ['drive'] });
  }, [client, completed]);

  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openFolder = (id: string | null) => {
    if (id) changes.opened(id);
    if (id && folder) setOpen((was) => new Set([...was, folder.id]));
    setParams(id ? { folder: id } : {});
  };
  // The file the page itself last put in the address: any other there came from a link or a search, and opens.
  const selectedHere = useRef<string | null>(null);
  const select = (id: string | null) => {
    selectedHere.current = id;
    if (id) changes.opened(id);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('file', id);
        else next.delete('file');
        return next;
      },
      { replace: true },
    );
  };

  const entries = listing.data?.entries ?? [];
  // A file linked from the chat (?file=) is opened by the address: its mark clears like any opened row.
  useEffect(() => {
    if (selectedId) changes.opened(selectedId);
    else selectedHere.current = null;
  }, [selectedId, changes]);
  // Only put a picked entry in ?file= when its details pane is open; a previewable file there would open the viewer on reload.
  const selectPicked = (ids: readonly string[]) => {
    if (ids.length !== 1) return select(null);
    const one = entries.find((entry) => entry.id === ids[0]);
    select(one && !isViewable(one) ? one.id : null);
  };
  // A press on a row: plain opens a folder, opens a file with a preview in the viewer, or selects any other file and
  // shows its details;
  // ⌘/Ctrl toggles it; Shift takes the range from the last one.
  const pressRow = (event: ReactMouseEvent, entry: DriveEntry) => {
    if (event.shiftKey && anchor.current) {
      const from = entries.findIndex((e) => e.id === anchor.current);
      const to = entries.findIndex((e) => e.id === entry.id);
      if (from >= 0 && to >= 0) {
        const range = entries.slice(Math.min(from, to), Math.max(from, to) + 1).map((e) => e.id);
        setPicked(range);
        selectPicked(range);
        return;
      }
    }
    anchor.current = entry.id;
    if (event.metaKey || event.ctrlKey) {
      const base = picked.length > 0 ? picked : selectedId ? [selectedId] : [];
      const next = base.includes(entry.id) ? base.filter((id) => id !== entry.id) : [...base, entry.id];
      setPicked(next);
      selectPicked(next);
      return;
    }
    if (entry.kind === 'FOLDER') return openFolder(entry.id);
    if (isViewable(entry)) return openViewer(entry);
    setPicked([entry.id]);
    select(entry.id);
  };
  // What the composer's chip carries: the picked rows, or the one the address names.
  const pickedIds = picked.length > 0 ? picked : selectedId ? [selectedId] : [];
  const selectedEntries = useMemo(() => {
    const pickedSet = new Set(pickedIds);
    return entries.filter((entry) => pickedSet.has(entry.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedIds.join(','), listing.data]);
  const selectedFiles = useMemo(() => selectedEntries.filter((entry) => entry.kind === 'FILE'), [selectedEntries]);
  const selectedBytes = useMemo(() => selectedFiles.reduce((sum, entry) => sum + entry.sizeBytes, 0), [selectedFiles]);
  const selection = useMemo(() => {
    const here = new Map(entries.map((e) => [e.id, e.name]));
    const ids = pickedIds.filter((id) => here.has(id));
    return ids.length > 0 ? { ids, names: ids.map((id) => here.get(id)!) } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedIds.join(','), listing.data]);
  const clearSelection = () => {
    setPicked([]);
    select(null);
  };
  const windowWidth = useWindowWidth();
  // The folder column's border drags its width, as the wiki directory's does; until dragged, the stylesheet's.
  const [sideWidth, startSideResize] = useColumnWidth('orbit:drive-folders-width', '.files-page', '.files-list-wrap');
  // The search box looks through the whole drive; each result names the folder it is in.
  const searching = search.trim() !== '';
  const settled = useSettled(search.trim());
  const found = useQuery({ ...driveSearchQuery(settled), enabled: settled !== '' });
  // Marks are shown once: leaving a folder clears what was shown there, and showing a folder persists its marks for
  // later visits without hiding them during this one.
  const prevFolderIdRef = useRef(folderId);
  useEffect(() => {
    if (prevFolderIdRef.current !== folderId) {
      prevFolderIdRef.current = folderId;
      changes.commitShown();
    }
  }, [folderId, changes.commitShown]);
  useEffect(() => {
    if (searching || !listing.data) return;
    const matchesFolder = folderId ? listing.data.folder.id === folderId : listing.data.folder.parentId === null;
    if (!matchesFolder) return;
    changes.shown(listing.data.entries.map((entry) => entry.id));
  }, [searching, folderId, listing.data, changes.shown]);
  const selected = entries.find((entry) => entry.id === selectedId) ?? null;
  // The files the viewer pages through: this folder's with a preview, in the list's order.
  const viewables = useMemo(() => (listing.data?.entries ?? []).filter(isViewable), [listing.data]);
  const viewed = viewing ? viewables.find((entry) => entry.id === viewing.id) ?? null : null;
  // The details pane is for what the viewer can't show (board drive-file-viewer 01, Q2 A): a file with a preview,
  // once its viewer is closed, stays selected in the list with no pane.
  const paneEntry = selected && !isViewable(selected) ? selected : null;
  const openViewer = (entry: DriveEntry, origin: ViewerOrigin = null) => {
    setPicked([entry.id]);
    select(entry.id);
    setViewing({ id: entry.id, origin });
  };
  // Drop ?file= when the viewer closes so a refresh does not reopen it; the row stays picked in the list.
  const closeViewer = () => {
    if (viewing) setPicked([viewing.id]);
    setViewing(null);
    if (selectedId) select(null);
  };
  // A file with a preview that the address names from a link or a search opens in the viewer, as a press on it would.
  useEffect(() => {
    if (!selected || selectedHere.current === selected.id) return;
    selectedHere.current = selected.id;
    if (isViewable(selected)) {
      setPicked([selected.id]);
      setViewing({ id: selected.id, origin: null });
    }
  }, [selected]);
  // Enter or Space opens the selected file, as Finder's and Google Drive's do, unless a field, a button, a menu or a
  // dialog has the key.
  const activeEntry = pickedIds.length === 1 ? entries.find((entry) => entry.id === pickedIds[0]) ?? null : null;
  const selectedViewable = activeEntry && isViewable(activeEntry) && !viewing && !dialog && !renaming ? activeEntry : null;
  useEffect(() => {
    if (!selectedViewable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.isContentEditable) return;
      if (target?.closest('input, textarea, select, button, a, [role="menu"], [role="menuitem"], [role="dialog"], [role="tree"]')) return;
      event.preventDefault();
      openViewer(selectedViewable);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedViewable]);
  // Escape clears a multi-selection when no overlay (viewer, dialog, menu, inline rename) owns the key.
  const multiSelected = !searching && selectedEntries.length >= 2 && !viewing && !dialog && !renaming && !contextMenu;
  useEffect(() => {
    if (!multiSelected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [role="menu"], [role="dialog"]')) return;
      clearSelection();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiSelected]);
  const linkOf = (entry: DriveEntry) => links.data?.find((link) => link.root.id === entry.id) ?? null;
  const folderName = folder?.parentId ? folder.name : 'Drive';

  const dropInto = (event: DragEvent, target: { id: string; name: string } | null) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDropOver(false);
    const into = target ?? (folder ? { id: folder.id, name: folderName } : null);
    if (!into) return;
    void droppedFiles(event.dataTransfer).then((files) => files.length > 0 && upload(files, into));
  };

  // A row picked up: its drag image is the compact title card a session's is, and the rows it carries dim in place.
  const startRowDrag = (event: DragEvent, entry: DriveEntry) => {
    // Dragging one of the picked rows takes the whole pick; any other row goes alone.
    const ids = pickedIds.includes(entry.id) ? pickedIds : [entry.id];
    event.dataTransfer.setData(DRIVE_ROWS_DRAG_TYPE, JSON.stringify({ ids }));
    event.dataTransfer.effectAllowed = 'move';
    setTitleDragImage(event.dataTransfer, ids.length === 1 ? entry.name : `${ids.length} items`);
    setDraggingIds(ids);
  };
  const endRowDrag = () => {
    setDraggingIds([]);
    setRowTarget(null);
  };
  // A row (or the picked rows) dragged onto a folder in the tree moves there; rows already there are left alone.
  const dropRows = (event: DragEvent, into: { id: string; name: string }) => {
    event.preventDefault();
    event.stopPropagation();
    let ids: string[] = [];
    try {
      ids = (JSON.parse(event.dataTransfer.getData(DRIVE_ROWS_DRAG_TYPE)) as { ids?: string[] }).ids ?? [];
    } catch {
      return;
    }
    // A folder dragged from the tree need not be in this folder's listing: only the rows the list knows are
    // checked for already being here; the rest go to the server, which leaves a move to the same folder alone.
    const moving = ids.filter((id) => id !== into.id && entries.find((entry) => entry.id === id)?.parentId !== into.id);
    if (moving.length === 0) return;
    setPicked([]);
    void (async () => {
      const moved: Array<{ name: string | null }> = [];
      for (const id of moving) {
        const entry = entries.find((candidate) => candidate.id === id);
        try {
          await moveDriveEntry(id, into.id);
          moved.push({ name: entry?.name ?? null });
        } catch (error) {
          toast.error(`Couldn't move ${entry?.name ?? 'the item'}`, messageOf(error));
        }
      }
      if (moved.length === 0) return;
      await client.invalidateQueries({ queryKey: ['drive'] });
      if (moved.length === 1) toast.success(`Moved to ${into.name}`, moved[0]!.name ?? undefined);
      else {
        const names = moved.map((item) => item.name).filter((name): name is string => name != null);
        toast.success(`Moved ${moved.length} items to ${into.name}`, names.length > 0 ? names.join(', ') : undefined);
      }
    })();
  };

  // A folder row in the list takes a dragged row too, as a folder in the tree does.
  const folderTargetProps = (entry: DriveEntry) => {
    if (entry.kind !== 'FOLDER') return {};
    return {
      onDragOver: (event: DragEvent) => {
        if (!event.dataTransfer.types.includes(DRIVE_ROWS_DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        if (rowTarget !== entry.id) setRowTarget(entry.id);
      },
      onDragLeave: (event: DragEvent) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setRowTarget((target) => (target === entry.id ? null : target));
      },
      onDrop: (event: DragEvent) => {
        endRowDrag();
        dropRows(event, entry);
      },
    };
  };

  const newFolder = async (parentId: string | null) => {
    try {
      const made = await createDriveFolder(parentId, 'New folder');
      await client.invalidateQueries({ queryKey: ['drive', 'folder'] });
      setRenaming({ id: made.id, name: made.name });
    } catch (error) {
      toast.error("Couldn't make the folder", messageOf(error));
    }
  };

  const commitRename = async () => {
    if (!renaming) return;
    const entry = entries.find((e) => e.id === renaming.id);
    const name = renaming.name.trim();
    setRenaming(null);
    if (!entry || !name || name === entry.name) return;
    try {
      await renameDriveEntry(entry.id, name);
      await client.invalidateQueries({ queryKey: ['drive'] });
    } catch (error) {
      toast.error(`Couldn't rename ${entry.name}`, messageOf(error));
    }
  };

  const downloadOne = async (entry: Pick<DriveEntry, 'id' | 'name'>): Promise<void> => {
    if (downloadingRef.current.has(entry.id)) return;
    downloadingRef.current.add(entry.id);
    setDownloadingIds(new Set(downloadingRef.current));
    try {
      await download(toast, entry.id, entry.name);
    } finally {
      downloadingRef.current.delete(entry.id);
      setDownloadingIds(new Set(downloadingRef.current));
    }
  };

  const downloadMany = async (files: readonly DriveEntry[]): Promise<void> => {
    const targets = files.filter((entry) => entry.kind === 'FILE');
    for (let i = 0; i < targets.length; i += 1) {
      await downloadOne(targets[i]!);
      if (i < targets.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, BATCH_DOWNLOAD_DELAY_MS));
      }
    }
  };

  // Move to Trash asks nothing; Undo puts it back (board choice b).
  const moveToTrash = async (entry: DriveEntry) => {
    try {
      const { trashGroupId } = await trashDriveEntry(entry.id);
      if (selectedId === entry.id) select(null);
      setPicked((was) => (was.includes(entry.id) ? was.filter((id) => id !== entry.id) : was));
      await client.invalidateQueries({ queryKey: ['drive'] });
      showToast({
        message: 'Moved to Trash',
        subtitle: entry.name,
        tone: 'neutral',
        icon: 'trash',
        key: `drive-trash-${entry.id}`,
        action: {
          label: 'Undo',
          ariaLabel: `Undo moving ${entry.name} to Trash`,
          onClick: () =>
            void restoreDriveGroup(trashGroupId)
              .then(() => client.invalidateQueries({ queryKey: ['drive'] }))
              .catch((error: unknown) => toast.error(`Couldn't restore ${entry.name}`, messageOf(error))),
        },
      });
    } catch (error) {
      toast.error(`Couldn't move ${entry.name} to Trash`, messageOf(error));
    }
  };

  const moveManyToTrash = async (items: readonly DriveEntry[]) => {
    if (items.length === 0) return;
    if (items.length === 1) return moveToTrash(items[0]!);
    const trashed: Array<{ entry: DriveEntry; trashGroupId: string }> = [];
    for (const entry of items) {
      try {
        const { trashGroupId } = await trashDriveEntry(entry.id);
        trashed.push({ entry, trashGroupId });
      } catch (error) {
        toast.error(`Couldn't move ${entry.name} to Trash`, messageOf(error));
      }
    }
    if (trashed.length === 0) return;
    clearSelection();
    await client.invalidateQueries({ queryKey: ['drive'] });
    const subtitle = trashed.map((item) => item.entry.name).join(', ');
    showToast({
      message: trashed.length === 1 ? 'Moved to Trash' : `Moved ${trashed.length} items to Trash`,
      subtitle,
      tone: 'neutral',
      icon: 'trash',
      key: `drive-trash-batch-${trashed[0]!.trashGroupId}`,
      action: {
        label: 'Undo',
        ariaLabel: `Undo moving ${trashed.length} items to Trash`,
        onClick: () =>
          void Promise.all(trashed.map((item) => restoreDriveGroup(item.trashGroupId)))
            .then(() => client.invalidateQueries({ queryKey: ['drive'] }))
            .catch((error: unknown) => toast.error("Couldn't restore items", messageOf(error))),
      },
    });
  };

  const openSearchEntry = (entry: DriveEntry) => {
    const target = entry.kind === 'FOLDER' ? entry.id : entry.parentId;
    setSearch('');
    setParams(target ? (entry.kind === 'FOLDER' ? { folder: target } : { folder: target, file: entry.id }) : {});
  };

  const rowMenu = (entry: DriveEntry): MenuItem[] => [
    entry.kind === 'FOLDER'
      ? { key: 'open', label: 'Open', onSelect: () => openFolder(entry.id) }
      : { key: 'open', label: 'Open', onSelect: () => (isViewable(entry) ? openViewer(entry) : select(entry.id)) },
    ...(entry.kind === 'FILE'
      ? [
          { key: 'download', label: 'Download', onSelect: () => void downloadOne(entry) },
          {
            key: 'share',
            label: 'Share link…',
            onSelect: () => setDialog({ kind: 'share', entry, moveToCurrent: false }),
          },
        ]
      : []),
    { type: 'separator', key: 'sep-1' },
    { key: 'rename', label: 'Rename', onSelect: () => setRenaming({ id: entry.id, name: entry.name }) },
    { key: 'move', label: 'Move to…', onSelect: () => setDialog({ kind: 'move', entries: [entry] }) },
    { key: 'new-folder', label: 'New folder here', onSelect: () => void newFolder(folder?.id ?? null) },
    { type: 'separator', key: 'sep-2' },
    { key: 'trash', label: 'Move to Trash', danger: true, onSelect: () => void moveToTrash(entry) },
  ];

  const multiRowMenu = (items: readonly DriveEntry[]): MenuItem[] => {
    const files = items.filter((entry) => entry.kind === 'FILE');
    return [
      ...(files.length > 0
        ? [
            {
              key: 'download',
              label: files.length === 1 ? 'Download 1 file' : `Download ${files.length} files`,
              onSelect: () => void downloadMany(files),
            },
          ]
        : []),
      {
        key: 'move',
        label: `Move ${items.length} items to…`,
        onSelect: () => setDialog({ kind: 'move', entries: items }),
      },
      { type: 'separator', key: 'sep-1' },
      {
        key: 'trash',
        label: `Move ${items.length} items to Trash`,
        danger: true,
        onSelect: () => void moveManyToTrash(items),
      },
    ];
  };

  const searchRowMenu = (entry: DriveEntry): MenuItem[] => [
    { key: 'open', label: 'Open', onSelect: () => openSearchEntry(entry) },
    ...(entry.kind === 'FILE'
      ? [
          { key: 'download', label: 'Download', onSelect: () => void downloadOne(entry) },
          {
            key: 'share',
            label: 'Share link…',
            onSelect: () => setDialog({ kind: 'share', entry, moveToCurrent: false }),
          },
        ]
      : []),
    { type: 'separator', key: 'sep-1' },
    { key: 'move', label: 'Move to…', onSelect: () => setDialog({ kind: 'move', entries: [entry] }) },
    { type: 'separator', key: 'sep-2' },
    { key: 'trash', label: 'Move to Trash', danger: true, onSelect: () => void moveToTrash(entry) },
  ];

  const downloadButton = (entry: DriveEntry) => {
    if (entry.kind !== 'FILE') return null;
    const busy = downloadingIds.has(entry.id);
    return (
      <Tooltip content="Download" side="top" disabled={busy}>
        <button
          type="button"
          className={`files-row-download${busy ? ' busy' : ''}`}
          aria-label={`Download ${entry.name}`}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={() => void downloadOne(entry)}
        >
          {busy ? <LoadingOutlined spin /> : <DownloadOutlined />}
        </button>
      </Tooltip>
    );
  };

  const moreButton = (entry: DriveEntry, className = 'files-row-more', items?: MenuItem[]) => (
    <Menu
      items={items ?? rowMenu(entry)}
      returnFocus={renameInput}
      trigger={
        <button type="button" className={className} aria-label={`More for ${entry.name}`}>
          <EllipsisOutlined />
        </button>
      }
    />
  );

  const openRowContextMenu = (event: ReactMouseEvent, entry: DriveEntry) => {
    if (renaming?.id === entry.id) return;
    event.preventDefault();
    if (selectedEntries.length > 1 && selectedEntries.some((item) => item.id === entry.id)) {
      setContextMenu({ entries: selectedEntries, x: event.clientX, y: event.clientY });
      return;
    }
    anchor.current = entry.id;
    setPicked([entry.id]);
    if (selectedId && selectedId !== entry.id) select(null);
    setContextMenu({ entries: [entry], x: event.clientX, y: event.clientY });
  };

  const openSearchContextMenu = (event: ReactMouseEvent, entry: DriveEntry) => {
    event.preventDefault();
    setContextMenu({ entries: [entry], x: event.clientX, y: event.clientY, fromSearch: true });
  };

  // Rows of uploads into this folder that are still going, greyed under the folder's own (board frame 3).
  const pending = uploads.filter(
    (u) => folder && u.parentId === folder.id && !u.relativePath && u.status !== 'done',
  );

  const crumbs = (here.data?.path ?? '').split('/').filter(Boolean);

  return (
    <DriveChatHost folderId={folder?.parentId ? folder.id : null} folderName={folder ? folderName : null} selection={selection}>
      {({ chatOpen, agents }) => {
      const overlay = driveDetailsOverlay(chatOpen, windowWidth);
      return (
      <div
        className={`files-page${overlay ? ' details-over' : ''}`}
        style={sideWidth === null ? undefined : ({ '--files-side-w': `${sideWidth}px` } as CSSProperties)}
      >
        <header className="files-head">
          <h1 className="files-title">
            {crumbs.length === 0 ? (
              'Drive'
            ) : (
              <>
                <Link to="/drive" className="files-title-parent">
                  Drive
                </Link>
                {crumbs.map((name, i) => (
                  <span key={`${name}-${i}`}>
                    <span className="files-title-sep"> / </span>
                    {i === crumbs.length - 2 && folder?.parentId && folder.parentId !== rootId ? (
                      <button type="button" className="files-title-parent" onClick={() => openFolder(folder.parentId)}>
                        {name}
                      </button>
                    ) : (
                      <span className={i === crumbs.length - 1 ? undefined : 'files-title-parent'}>{name}</span>
                    )}
                  </span>
                ))}
              </>
            )}
          </h1>
          <DriveStoragePill />
          <div className="files-head-actions">
            <Input
              className="files-search-box"
              prefix={<SearchOutlined />}
              aria-label="Search Drive"
              placeholder="Search Drive"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button icon={<FolderAddOutlined />} onClick={() => void newFolder(folder?.id ?? null)}>
              New folder
            </Button>
            <Button icon={<UploadOutlined />} onClick={() => picker.current?.click()}>
              Upload
            </Button>
            <DriveAgentsButton agents={agents} />
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label="Files to upload"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = '';
                if (folder && files.length > 0) upload(files.map((file) => ({ file, relativePath: null })), { id: folder.id, name: folderName });
              }}
            />
          </div>
        </header>
        <div className="files-body">
          <div className="files-side">
            <nav className="files-tree" role="tree" aria-label="Folders">
              {rootId && (
                <TreeFolder
                  folder={{ id: rootId, name: 'Drive', root: true }}
                  depth={0}
                  current={folder?.id ?? ''}
                  open={open}
                  toggle={toggle}
                  onOpen={openFolder}
                  onDropFiles={(event, target) => dropInto(event, target)}
                  onDropRows={(event, target) => dropRows(event, target)}
                  markOf={changes.markOf}
                  onShown={changes.shown}
                />
              )}
            </nav>
            <div className="files-side-resizer" role="separator" aria-orientation="vertical" aria-label="Resize folders" onMouseDown={startSideResize} />
          </div>
          <section
            className={`files-list-wrap${dropOver ? ' drop-over' : ''}`}
            aria-label={`${folderName} contents`}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              setDropOver(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(false);
            }}
            onDrop={(event) => dropInto(event, null)}
          >
            {searching ? (
              <div className="files-search" role="region" aria-label="Search results">
                {found.isError ? (
                  <div className="files-empty" role="alert">
                    Couldn't search: {messageOf(found.error)}
                  </div>
                ) : settled !== search.trim() || found.isPending ? (
                  <div className="files-empty">Searching…</div>
                ) : found.data.entries.length === 0 ? (
                  <div className="files-empty">Nothing matches “{settled}”.</div>
                ) : (
                  <table className="files-list">
                    <colgroup>
                      <col className="files-col-name" />
                      <col className="files-col-writer" />
                      <col className="files-col-size" />
                      <col className="files-col-when" />
                      <col className="files-col-more" />
                      </colgroup>
                    <thead>
                      <tr>
                        <th className="files-col-name">Name</th>
                        <th className="files-col-writer">Folder</th>
                        <th className="files-col-size">Size</th>
                        <th className="files-col-when">Modified</th>
                        <th className="files-col-more" aria-label="Actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {found.data.entries.map((entry) => (
                        <tr
                          key={entry.id}
                          data-entry={entry.name}
                          className="files-row"
                          onClick={() => openSearchEntry(entry)}
                          onContextMenu={(event) => openSearchContextMenu(event, entry)}
                        >
                          <td className="files-col-name">
                            <span className="files-name-cell">
                              <EntryIcon entry={entry} />
                              <span className="files-name">{entry.name}</span>
                            </span>
                          </td>
                          <td className="files-col-writer">{entry.folderPath === '/' ? 'Drive' : `Drive${entry.folderPath}`}</td>
                          <td className="files-col-size">{entry.kind === 'FILE' ? formatSize(entry.sizeBytes) : '—'}</td>
                          <td className="files-col-when">{formatWhen(entry.lastWriter.at)}</td>
                          <td className="files-col-more" onClick={(event) => event.stopPropagation()}>
                            <span className="files-row-actions">
                              {downloadButton(entry)}
                              {moreButton(entry, 'files-row-more', searchRowMenu(entry))}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ) : listing.isError ? (
              <div className="files-empty" role="alert">
                Couldn't read this folder: {messageOf(listing.error)}
              </div>
            ) : (
              <>
              {selectedEntries.length >= 2 && (
                <div className="files-selection-bar" role="toolbar" aria-label="Selection actions">
                  <span className="files-selection-count">{selectedEntries.length} selected</span>
                  {selectedFiles.length > 0 && (
                    <span className="files-selection-meta">· {formatSize(selectedBytes)}</span>
                  )}
                  <div className="files-selection-actions">
                    {selectedFiles.length > 0 && (
                      <Button
                        size="small"
                        variant="primary"
                        icon={<DownloadOutlined />}
                        onClick={() => void downloadMany(selectedFiles)}
                      >
                        Download ({selectedFiles.length})
                      </Button>
                    )}
                    <Button size="small" onClick={() => setDialog({ kind: 'move', entries: selectedEntries })}>
                      Move to…
                    </Button>
                    <Button size="small" danger onClick={() => void moveManyToTrash(selectedEntries)}>
                      Move to Trash
                    </Button>
                    <button
                      type="button"
                      className="files-selection-clear"
                      aria-label="Clear selection"
                      onClick={clearSelection}
                    >
                      <CloseOutlined />
                    </button>
                  </div>
                </div>
              )}
              <table className={`files-list${paneEntry ? ' no-writer' : ''}`}>
                <colgroup>
                      <col className="files-col-name" />
                      <col className="files-col-writer" />
                      <col className="files-col-size" />
                      <col className="files-col-when" />
                      <col className="files-col-more" />
                      </colgroup>
                <thead>
                  <tr>
                    <th className="files-col-name">Name</th>
                    <th className="files-col-writer">Last written by</th>
                    <th className="files-col-size">Size</th>
                    <th className="files-col-when">Modified</th>
                    <th className="files-col-more" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr
                      key={entry.id}
                      data-entry={entry.name}
                      className={`files-row${entry.id === selectedId || pickedIds.includes(entry.id) ? ' selected' : ''}${changes.markOf(entry.id) ? ' marked' : ''}${draggingIds.includes(entry.id) ? ' dragging' : ''}${rowTarget === entry.id ? ' drop-over' : ''}`}
                      aria-selected={entry.id === selectedId || pickedIds.includes(entry.id)}
                      {...folderTargetProps(entry)}
                      draggable
                      onDragStart={(event) => startRowDrag(event, entry)}
                      onDragEnd={endRowDrag}
                      onClick={(event) => pressRow(event, entry)}
                      onContextMenu={(event) => openRowContextMenu(event, entry)}
                    >
                      <td className="files-col-name">
                        <span className="files-name-cell">
                        <EntryIcon entry={entry} />
                        {renaming?.id === entry.id ? (
                          <Input
                            ref={renameInput}
                            autoFocus
                            size="small"
                            aria-label={`New name for ${entry.name}`}
                            value={renaming.name}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) => setRenaming({ id: entry.id, name: event.target.value })}
                            onFocus={(event) => {
                              const dot = entry.kind === 'FILE' ? entry.name.lastIndexOf('.') : -1;
                              event.target.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') void commitRename();
                              if (event.key === 'Escape') setRenaming(null);
                            }}
                          />
                        ) : (
                          <span className="files-name">{entry.name}</span>
                        )}
                        {linkOf(entry) && <LinkOutlined className="files-shared-mark" aria-label="Shared" />}
                        {changes.markOf(entry.id) && <span className="files-mark">{changes.markOf(entry.id)}</span>}
                        </span>
                      </td>
                      <td className="files-col-writer">
                        <DriveWriterName writer={entry.lastWriter} glyph />
                      </td>
                      <td className="files-col-size">{entry.kind === 'FILE' ? formatSize(entry.sizeBytes) : '—'}</td>
                      <td className="files-col-when">{formatWhen(entry.lastWriter.at)}</td>
                      <td className="files-col-more" onClick={(event) => event.stopPropagation()}>
                        <span className="files-row-actions">
                          {downloadButton(entry)}
                          {moreButton(
                            entry,
                            'files-row-more',
                            selectedEntries.length > 1 && selectedEntries.some((item) => item.id === entry.id)
                              ? multiRowMenu(selectedEntries)
                              : undefined,
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {pending.map((u) => (
                    <tr key={u.key} className="files-row pending" data-entry={u.name}>
                      <td className="files-col-name">
                        <span className="files-name-cell">
                          <EntryIcon entry={{ kind: 'FILE', name: u.name }} />
                          <span className="files-name">{u.name}</span>
                        </span>
                      </td>
                      <td className="files-col-writer">
                        {pendingStatus(u)} <DrivePendingActions upload={u} />
                      </td>
                      <td className="files-col-size">{formatSize(u.size)}</td>
                      <td className="files-col-when">—</td>
                      <td />
                    </tr>
                  ))}
                </tbody>
              </table>
              </>
            )}
            {listing.data && entries.length === 0 && pending.length === 0 && (
              <div className="files-empty">Nothing here yet. Drop files or folders here, or press Upload.</div>
            )}
            {dropOver && (
              <div className="files-drop-hint" aria-hidden="true">
                <strong>Drop to upload to {folderName}</strong>
                <span>Files or folders, any size</span>
              </div>
            )}
          </section>
          {paneEntry && (
            <DetailsPane
              entry={paneEntry}
              link={linkOf(paneEntry)}
              menu={moreButton(paneEntry, 'files-pane-more')}
              onShare={(moveToCurrent) => setDialog({ kind: 'share', entry: paneEntry, moveToCurrent })}
              onOpenFolder={openFolder}
              overlay={overlay}
              onClose={() => {
                setPicked([]);
                select(null);
              }}
            />
          )}
        </div>
        {viewed && (
          <DriveViewer
            files={viewables}
            file={viewed}
            origin={viewing?.origin ?? null}
            onView={(entry) => openViewer(entry, viewing?.origin ?? null)}
            onClose={closeViewer}
            onShare={() => {
              closeViewer();
              setDialog({ kind: 'share', entry: viewed, moveToCurrent: false });
            }}
            details={(entry) => (
              <DetailsPane
                entry={entry}
                link={linkOf(entry)}
                inViewer
                // Rename, Move and the rest act on the list and its dialogs, so the viewer closes first.
                menu={
                  <Menu
                    items={rowMenu(entry)
                      .filter((item) => item.key !== 'open')
                      .map((item) =>
                        'onSelect' in item && item.onSelect
                          ? { ...item, onSelect: () => { closeViewer(); item.onSelect!(); } }
                          : item,
                      )}
                    trigger={
                      <button type="button" className="files-pane-more" aria-label={`More for ${entry.name}`}>
                        <EllipsisOutlined />
                      </button>
                    }
                  />
                }
                onShare={(moveToCurrent) => {
                  closeViewer();
                  setDialog({ kind: 'share', entry, moveToCurrent });
                }}
                onOpenFolder={openFolder}
                overlay={false}
                onClose={closeViewer}
              />
            )}
          />
        )}
        {dialog?.kind === 'move' && rootId && (
          <DriveMoveDialog
            entries={dialog.entries}
            rootId={rootId}
            onMoved={() => {
              if (dialog.entries.length > 1) clearSelection();
            }}
            onClose={() => setDialog(null)}
          />
        )}
        {contextMenu && (
          <Menu
            key={`${contextMenu.x}:${contextMenu.y}`}
            open
            nativeButton={false}
            returnFocus={renameInput}
            onOpenChange={(next) => {
              if (!next) setContextMenu(null);
            }}
            trigger={<span className="files-menu-point" style={{ left: contextMenu.x, top: contextMenu.y }} />}
            items={
              contextMenu.fromSearch
                ? searchRowMenu(contextMenu.entries[0]!)
                : contextMenu.entries.length > 1
                  ? multiRowMenu(contextMenu.entries)
                  : rowMenu(contextMenu.entries[0]!)
            }
          />
        )}
        {dialog?.kind === 'share' && (
          <DriveShareDialog
            file={dialog.entry}
            existing={linkOf(dialog.entry)}
            moveToCurrent={dialog.moveToCurrent}
            onClose={() => setDialog(null)}
          />
        )}
      </div>
      );
      }}
    </DriveChatHost>
  );
}
