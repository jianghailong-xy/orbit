import '../../pages/DrivePage.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/common';
import { DownloadOutlined, FileOutlined, FolderOutlined, InfoCircleOutlined, LinkOutlined } from '@ant-design/icons';
import Markdown from '../Markdown';
import { Button } from '../ui/Button';
import { ImagePreview, type ImagePreviewAction } from '../ui/ImagePreview';
import { OverlayScope } from '../ui/Overlay';
import {
  codeLanguage,
  downloadDriveFile,
  driveBlob,
  drivePlayUrl,
  formatSize,
  formatWhen,
  hasPreview,
  isHtml,
  isMarkdown,
  isPdf,
  isVideo,
  messageOf,
  PDF_PREVIEW_BYTES,
  PICTURE_PREVIEW_BYTES,
  pictureType,
  previewText,
  TEXT_PREVIEW_BYTES,
  type DriveEntry,
} from '../../lib/drive';
import { useToast } from '../../lib/toast';
import { userFileUrl } from '../../lib/userFile';
import { DriveWriterName } from './DriveWriterName';

/** Where a press opened the viewer from, for its opening zoom: the centre of what was pressed, or the middle. */
export type ViewerOrigin = { x: number; y: number } | null;

/** Centre of an element in viewport coordinates, or null when unmeasured (e.g. jsdom). */
export function viewerOriginOf(element: Element | null): ViewerOrigin {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * A file the viewer can show: a picture, video, Markdown, PDF, web page, or text or code (board drive-file-viewer 01 ②).
 * A session's file cards open these in place and any other file on the Drive page, where the viewer opens it too.
 */
export const isViewableDriveEntry = (entry: DriveEntry) => entry.kind === 'FILE' && hasPreview(entry.name);

/** Which bytes a picture is: a new version or a rewrite reads it again. */
const pictureKey = (file: DriveEntry) => `${file.id}:${file.currentVersionId}:${file.seq}`;

/** Read as text (Markdown, web pages, text and code) rather than as whole bytes. */
const readsAsText = (file: DriveEntry) =>
  hasPreview(file.name) && pictureType(file.name) == null && !isPdf(file.name) && !isVideo(file.name);

/** Download a file (or one version) through the browser's own download; a failure is said in a toast. */
export async function downloadDriveEntry(
  toast: ReturnType<typeof useToast>,
  fileId: string,
  name: string,
  versionId?: string,
): Promise<void> {
  try {
    await downloadDriveFile(fileId, versionId);
  } catch (error) {
    toast.error(`Couldn't download ${name}`, messageOf(error));
  }
}

/** MIME type for a file previewed from a blob URL (pictures and PDFs up to their preview cap), or null otherwise. */
function previewBlobType(file: DriveEntry): string | null {
  const picture = pictureType(file.name);
  if (picture) return file.sizeBytes <= PICTURE_PREVIEW_BYTES ? picture : null;
  if (isPdf(file.name)) return file.sizeBytes <= PDF_PREVIEW_BYTES ? 'application/pdf' : null;
  return null;
}

/**
 * Blob URLs for the viewer's pictures and PDFs, read as each is shown and one either side ahead of it, so paging back
 * and forth between images or PDFs does not re-fetch or flash an empty frame; those that could not be read are in
 * `failed`. All are let go when the viewer closes.
 */
function usePreviewBlobUrls(files: readonly DriveEntry[], current: number) {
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
      const type = previewBlobType(file);
      if (!type || asked.current.has(key)) continue;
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
 * paging a folder's files or showing one file opened in place from a session. A picture is drawn as the
 * transcript draws one; any other file is a page in its place (DocumentPage), and one with no preview says so there.
 */
export function DriveViewer({
  files,
  file,
  origin = null,
  onView,
  onClose,
  onShare,
  onShowInDrive,
  details,
}: {
  files: readonly DriveEntry[];
  file: DriveEntry;
  origin?: ViewerOrigin;
  onView?: (file: DriveEntry) => void;
  onClose: () => void;
  onShare?: () => void;
  onShowInDrive?: () => void;
  details?: (file: DriveEntry) => ReactNode;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const current = Math.max(0, files.indexOf(file));
  const { urls, failed } = usePreviewBlobUrls(files, current);
  const [showDetails, setShowDetails] = useState(false);
  const picture = pictureType(file.name) != null;
  const tooLarge = picture && file.sizeBytes > PICTURE_PREVIEW_BYTES;
  // The text on either side is read ahead, as the pictures are.
  useEffect(() => {
    for (const near of [files[current - 1], files[current + 1]]) {
      if (near && readsAsText(near)) void client.prefetchQuery(fileTextQuery(near));
    }
  }, [client, files, current]);
  const actions: ImagePreviewAction[] = [
    {
      key: 'download',
      label: 'Download',
      icon: <DownloadOutlined aria-hidden />,
      onClick: () => void downloadDriveEntry(toast, file.id, file.name),
    },
    ...(onShare ? [{ key: 'share', label: 'Share link…', icon: <LinkOutlined aria-hidden />, onClick: onShare }] : []),
    ...(details
      ? [
          {
            key: 'details',
            label: 'Details',
            icon: <InfoCircleOutlined aria-hidden />,
            pressed: showDetails,
            onClick: () => setShowDetails((shown) => !shown),
          },
        ]
      : []),
    ...(onShowInDrive
      ? [
          {
            key: 'show-in-drive',
            label: 'Show in Drive',
            icon: <FolderOutlined aria-hidden />,
            onClick: onShowInDrive,
          },
        ]
      : []),
  ];
  return (
    <ImagePreview
      group={Boolean(onView)}
      open
      whole
      allowFullscreen
      items={files.map((each) => ({ src: urls.get(pictureKey(each)), alt: each.name }))}
      current={current}
      onCurrentChange={onView ? (index) => onView(files[index]!) : undefined}
      onClose={onClose}
      origin={origin}
      stage={
        picture ? undefined : (
          <DocumentPage
            key={pictureKey(file)}
            file={file}
            pdfUrl={urls.get(pictureKey(file))}
            pdfFailed={failed.has(pictureKey(file))}
            onShare={onShare}
          />
        )
      }
      aside={details && showDetails ? <OverlayScope>{details(file)}</OverlayScope> : undefined}
      onAsideClose={() => setShowDetails(false)}
      caption={
        <div className="files-viewer-caption">
          <div className="files-viewer-name" title={file.name}>{file.name}</div>
          <div>
            {formatSize(file.sizeBytes)}
            {file.lastWriter ? (
              <>
                {' · '}
                <DriveWriterName writer={file.lastWriter} />
                {' · '}
                {formatWhen(file.lastWriter.at)}
              </>
            ) : null}
          </div>
          {tooLarge ? (
            <div>Too large to preview ({formatSize(file.sizeBytes)}). Download it to open.</div>
          ) : picture && failed.has(pictureKey(file)) ? (
            <div>Couldn't load the picture.</div>
          ) : null}
        </div>
      }
      actions={actions}
    />
  );
}

/**
 * A file other than a picture, in the viewer's stage: a video, rendered Markdown, the browser's PDF viewer, a web page,
 * or text; or, for a file that is none of these, that it has no preview.
 */
function DocumentPage({
  file,
  pdfUrl,
  pdfFailed,
  onShare,
}: {
  file: DriveEntry;
  pdfUrl?: string;
  pdfFailed: boolean;
  onShare?: () => void;
}) {
  if (!hasPreview(file.name)) return <NoPreviewPage file={file} onShare={onShare} />;
  if (isVideo(file.name)) return <VideoPage file={file} />;
  if (isMarkdown(file.name)) return <MarkdownPage file={file} />;
  if (isPdf(file.name)) {
    if (file.sizeBytes > PDF_PREVIEW_BYTES) {
      return <DocumentMessage>Too large to preview ({formatSize(file.sizeBytes)}). Download it to open.</DocumentMessage>;
    }
    return <PdfPage file={file} url={pdfUrl} failed={pdfFailed} />;
  }
  if (isHtml(file.name)) return <HtmlPage file={file} />;
  return <TextPage file={file} />;
}

/** What stands in a page's place while it loads, or when it can't be shown. */
function DocumentMessage({ children }: { children: ReactNode }) {
  return <div className="files-doc files-doc-message">{children}</div>;
}

/** A file of a kind Drive can't show (board drive-file-details 02, C): its name, and what can be done with it. */
function NoPreviewPage({ file, onShare }: { file: DriveEntry; onShare?: () => void }) {
  const toast = useToast();
  return (
    <div className="files-no-preview">
      <FileOutlined className="files-no-preview-icon" aria-hidden />
      <h3>{file.name}</h3>
      <p>{formatSize(file.sizeBytes)} · No preview for this kind of file</p>
      <div className="files-no-preview-actions">
        <Button icon={<DownloadOutlined />} onClick={() => void downloadDriveEntry(toast, file.id, file.name)}>
          Download
        </Button>
        {onShare && (
          <Button variant="primary" icon={<LinkOutlined />} onClick={onShare}>
            Share link…
          </Button>
        )}
      </div>
    </div>
  );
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
            <Button variant="primary" icon={<DownloadOutlined />} onClick={() => void downloadDriveEntry(toast, file.id, file.name)}>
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

/**
 * A PDF in the browser's own viewer, in a frame (nginx.conf's frame-src admits the blob: URL).
 * `#navpanes=0` starts with the browser's thumbnail sidebar collapsed so the page uses the full frame width
 * (still toggleable from the PDF viewer's own menu).
 */
function PdfPage({ file, url, failed }: { file: DriveEntry; url: string | undefined; failed: boolean }) {
  if (failed) return <DocumentMessage>Couldn't load the preview.</DocumentMessage>;
  if (!url) return <DocumentMessage>Loading preview…</DocumentMessage>;
  return <iframe className="files-doc files-doc-pdf" src={`${url}#navpanes=0`} title={file.name} />;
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
  const read = useFileText(file);
  const words = useMemo(() => (read.data === undefined ? undefined : previewText(file.name, read.data)), [read.data, file.name]);
  const language = codeLanguage(file.name);
  const coloured = useMemo(
    () =>
      words !== undefined && language && words.length <= COLOUR_CHARS
        ? hljs.highlight(words, { language, ignoreIllegals: true }).value
        : null,
    [words, language],
  );
  if (read.isError) return <DocumentMessage>Couldn't load the preview.</DocumentMessage>;
  if (words === undefined) return <DocumentMessage>Loading preview…</DocumentMessage>;
  const lines = words.replace(/\n$/, '').split('\n').length;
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
          <pre className="files-doc-source">{words}</pre>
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
