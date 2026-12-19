import { useRightSlot } from '../lib/rightSlot';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  CloseOutlined,
  DownloadOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  LeftOutlined,
} from '@ant-design/icons';
import hljs from 'highlight.js/lib/common';
import remarkGfm from 'remark-gfm';
import {
  codeLanguage,
  formatSize,
  isHtml,
  isMarkdown,
  isPdf,
  isText,
  PDF_PREVIEW_BYTES,
  PICTURE_PREVIEW_BYTES,
  pictureType,
  TEXT_PREVIEW_BYTES,
} from '../lib/drive';
import { fileKind } from '../lib/fileKind';
import type { HtmlFileRequest } from '../lib/htmlFilePanel';
import { inertObjectUrl, isRasterImage, saveUserFile } from '../lib/userFile';
import Markdown from './Markdown';
import { Button } from './ui/Button';
import { Image } from './ui/Image';
import { Segmented } from './ui/Segmented';
import { Tooltip } from './ui/Tooltip';

/**
 * An HTML file from a reply, drawn with its own scripts running: an agent's mock board builds itself with
 * them, and a frame of this page's own making (srcdoc) would hold it to this page's policy, which runs no
 * inline script. HTML_FRAME_URL's policy puts it in an origin of its own (nginx.conf), and so does the
 * frame's sandbox. It says when it is ready, and is then sent the page.
 */
const HTML_FRAME_URL = '/html-frame.html';

/** Code longer than this is shown uncoloured: colouring a megabyte would hold the page up for seconds. */
const COLOUR_CHARS = 200_000;

export type FilePreviewKind = 'html' | 'markdown' | 'pdf' | 'text' | 'image';

/**
 * How a file in a conversation or question card is previewed in-app, or null when it can only be downloaded.
 * Covers HTML, Markdown, PDF, text/code, and raster images (never SVG, which stays download-only here).
 */
export function previewFileKind(name: string, mime?: string): FilePreviewKind | null {
  const clean = (name.split(/[?#]/)[0] ?? name).split(/[\\/]/).pop() ?? '';
  if (isHtml(clean)) return 'html';
  if (isMarkdown(clean)) return 'markdown';
  if (isPdf(clean)) return 'pdf';
  if (isText(clean)) return 'text';
  if (pictureType(clean)) return 'image';
  const bare = mime?.split(';')[0].trim().toLowerCase() ?? '';
  if (bare === 'text/html') return 'html';
  if (bare === 'text/markdown') return 'markdown';
  if (bare === 'application/pdf') return 'pdf';
  if (bare.startsWith('text/') || bare === 'application/json' || bare === 'application/xml') return 'text';
  if (isRasterImage(bare)) return 'image';
  return null;
}

export interface LoadedPreviewFile {
  kind: FilePreviewKind;
  blob: Blob;
  /** Decoded UTF-8 text (for html, markdown, text); head-truncated at TEXT_PREVIEW_BYTES for markdown/text. */
  text: string | null;
  truncated: boolean;
  /** Object URL labelled application/pdf (for pdf, when within PDF_PREVIEW_BYTES). */
  pdfUrl: string | null;
  /** Object URL for a raster image (for image, when within PICTURE_PREVIEW_BYTES). */
  imageUrl: string | null;
  tooLarge: boolean;
}

/** The file's preview payload, read while `active`, again when `key` or `kind` changes and on `retry`. */
export function usePreviewFile(
  key: string,
  kind: FilePreviewKind,
  load: () => Promise<string>,
  onError: ((error: unknown) => void) | undefined,
  active: boolean,
): { data: LoadedPreviewFile | null; failed: boolean; retry: () => void } {
  const [loaded, setLoaded] = useState<{ key: string; kind: FilePreviewKind; data: LoadedPreviewFile } | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef({ load, onError });
  loadRef.current = { load, onError };
  useEffect(() => {
    if (!active) return;
    let live = true;
    let urlToRevoke: string | null = null;
    setLoaded(null);
    loadRef.current.load()
      .then(async (url) => {
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`preview: ${res.status}`);
          const blob = await res.blob();
          if (!live) return;
          if (kind === 'html') {
            const text = await blob.text();
            if (live) setLoaded({ key, kind, data: { kind, blob, text, truncated: false, pdfUrl: null, imageUrl: null, tooLarge: false } });
            return;
          }
          if (kind === 'pdf') {
            if (blob.size > PDF_PREVIEW_BYTES) {
              setLoaded({ key, kind, data: { kind, blob, text: null, truncated: false, pdfUrl: null, imageUrl: null, tooLarge: true } });
              return;
            }
            const pdfUrl = inertObjectUrl(new Blob([blob], { type: 'application/pdf' }));
            if (!live) {
              URL.revokeObjectURL(pdfUrl);
              return;
            }
            urlToRevoke = pdfUrl;
            setLoaded({ key, kind, data: { kind, blob, text: null, truncated: false, pdfUrl, imageUrl: null, tooLarge: false } });
            return;
          }
          if (kind === 'image') {
            if (blob.size > PICTURE_PREVIEW_BYTES) {
              setLoaded({ key, kind, data: { kind, blob, text: null, truncated: false, pdfUrl: null, imageUrl: null, tooLarge: true } });
              return;
            }
            const imageUrl = inertObjectUrl(blob);
            if (!live) {
              URL.revokeObjectURL(imageUrl);
              return;
            }
            urlToRevoke = imageUrl;
            setLoaded({ key, kind, data: { kind, blob, text: null, truncated: false, pdfUrl: null, imageUrl, tooLarge: false } });
            return;
          }
          const truncated = blob.size > TEXT_PREVIEW_BYTES;
          const text = await (truncated ? blob.slice(0, TEXT_PREVIEW_BYTES) : blob).text();
          if (live) setLoaded({ key, kind, data: { kind, blob, text, truncated, pdfUrl: null, imageUrl: null, tooLarge: false } });
        } finally {
          URL.revokeObjectURL(url);
        }
      })
      .catch((error: unknown) => {
        if (!live) return;
        setLoaded('failed');
        loadRef.current.onError?.(error);
      });
    return () => {
      live = false;
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [key, kind, active, attempt]);
  return {
    data: active && loaded && loaded !== 'failed' && loaded.key === key && loaded.kind === kind ? loaded.data : null,
    failed: active && loaded === 'failed',
    retry: () => setAttempt((n) => n + 1),
  };
}

/** The frame the page is drawn in. It listens from its first render, so the frame's ready can never come first. */
export function HtmlFrame({ html, title, className, style }: { html: string; title: string; className?: string; style?: CSSProperties }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const htmlRef = useRef(html);
  htmlRef.current = html;
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame) return;
      // Its origin is opaque, so the page goes to `*`: it is sent only to this frame's own window.
      if (event.data?.type === 'orbit-html-preview-ready') {
        frame.postMessage({ type: 'orbit-html-preview', html: htmlRef.current }, '*');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  // A new page for the same frame starts it over: `key` remounts it, and its ready asks again.
  return <iframe key={html} ref={frameRef} className={className} style={style} sandbox="allow-scripts" src={HTML_FRAME_URL} title={title} />;
}

/**
 * The stylesheets a page links by a path of its own, which an upload of the page alone does not carry: a board's
 * `<link rel="stylesheet" href="board.css">` resolves against the frame's address, and the page draws unstyled. The
 * runner puts such stylesheets inside a page it uploads (standalone_html.go), so this names what it could not, and
 * what pages uploaded before it did still link. A `<base>` naming another site leaves them reachable.
 */
export function unattachedStylesheets(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = doc.querySelector('base[href]')?.getAttribute('href')?.trim() ?? '';
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(base)) return [];
  const names: string[] = [];
  for (const link of Array.from(doc.querySelectorAll('link[href]'))) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
    if (!rel.includes('stylesheet') || rel.includes('alternate')) continue;
    const href = (link.getAttribute('href') ?? '').trim();
    if (href === '' || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) continue;
    const name = href.split(/[?#]/)[0].split('/').pop() || href;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** One line over an HTML preview that links stylesheets it does not carry, so the page reads as missing them, not broken. */
export function MissingStylesNote({ data, className }: { data: LoadedPreviewFile; className: string }) {
  const names = useMemo(() => (data.kind === 'html' && data.text ? unattachedStylesheets(data.text) : []), [data]);
  if (names.length === 0) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return (
    <div className={`file-preview-styles-note ${className}`} role="note">
      This page may be missing styles: {list} {names.length === 1 ? "wasn't" : "weren't"} attached with it.
    </div>
  );
}

export function savePreviewFile(blob: Blob, name: string): void {
  saveUserFile(inertObjectUrl(blob), name);
}

function TruncatedNote({ size }: { size: number }) {
  return (
    <div className="file-preview-note">
      Showing the first {formatSize(TEXT_PREVIEW_BYTES)} of {formatSize(size)}. Download it to read all of it.
    </div>
  );
}

function TextPreviewBody({
  name,
  text,
  size,
  truncated,
  className,
}: {
  name: string;
  text: string;
  size: number;
  truncated: boolean;
  className: string;
}) {
  const language = codeLanguage(name);
  const coloured = useMemo(
    () =>
      language && text.length <= COLOUR_CHARS
        ? hljs.highlight(text, { language, ignoreIllegals: true }).value
        : null,
    [text, language],
  );
  const lines = text === '' ? 1 : text.replace(/\n$/, '').split('\n').length;
  return (
    <div className={`${className} file-preview-text`}>
      <div className="file-preview-code">
        <pre className="file-preview-lines" aria-hidden="true">
          {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
        </pre>
        {coloured != null ? (
          // highlight.js escapes the text it is given; what it adds is its own spans.
          <pre className="file-preview-source">
            <code className="hljs" dangerouslySetInnerHTML={{ __html: coloured }} />
          </pre>
        ) : (
          <pre className="file-preview-source">{text}</pre>
        )}
      </div>
      {truncated && <TruncatedNote size={size} />}
    </div>
  );
}

/** Renders the loaded file content inside either the right-hand panel or the fallback dialog. */
export function FilePreviewBody({
  name,
  data,
  frameClassName,
  frameStyle,
  docClassName,
  stateClassName,
}: {
  name: string;
  data: LoadedPreviewFile;
  frameClassName: string;
  frameStyle?: CSSProperties;
  docClassName: string;
  stateClassName: string;
}) {
  if (data.kind === 'html') {
    return <HtmlFrame html={data.text ?? ''} title={name} className={frameClassName} style={frameStyle} />;
  }
  if (data.kind === 'pdf') {
    if (data.tooLarge || !data.pdfUrl) {
      return (
        <div className={stateClassName}>
          Too large to preview ({formatSize(data.blob.size)}). Download it to open.
        </div>
      );
    }
    return <iframe className={frameClassName} src={data.pdfUrl} title={name} />;
  }
  if (data.kind === 'image') {
    if (data.tooLarge || !data.imageUrl) {
      return (
        <div className={stateClassName}>
          Too large to preview ({formatSize(data.blob.size)}). Download it to open.
        </div>
      );
    }
    return (
      <div className={`${docClassName} file-preview-image-wrap`}>
        <Image className="file-preview-image" src={data.imageUrl} alt={name} />
      </div>
    );
  }
  if (data.kind === 'markdown') {
    return (
      <div className={`${docClassName} file-preview-markdown-wrap`}>
        <div className="file-preview-markdown md">
          <Markdown remarkPlugins={[remarkGfm]}>{data.text ?? ''}</Markdown>
        </div>
        {data.truncated && <TruncatedNote size={data.blob.size} />}
      </div>
    );
  }
  return (
    <TextPreviewBody
      name={name}
      text={data.text ?? ''}
      size={data.blob.size}
      truncated={data.truncated}
      className={docClassName}
    />
  );
}

/** The width a page is laid out at before Fit scales it down to the panel: a desktop window's. */
export const FIT_PAGE_WIDTH = 1440;

type Zoom = 'fit' | 'actual';

/**
 * The file in the right panel (docs/mocks/html-preview-panel): the project column's head (title, a grey line
 * naming the file, icon buttons), "‹ project" when it took the project page's place, and the preview under it.
 * For HTML, Fit lays the page out at FIT_PAGE_WIDTH and scales it to the panel, so a board drawn for a desktop keeps
 * its shape; 100% draws it at the panel's own width, 1:1. Code, Markdown, and PDF fill the panel directly.
 */
export function HtmlFilePanel({
  file,
  onClose,
  expanded,
  onExpandedChange,
}: {
  file: HtmlFileRequest;
  onClose: () => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const { below, back } = useRightSlot();
  const kind = previewFileKind(file.name, file.mime) ?? 'text';
  const { data, failed, retry } = usePreviewFile(file.key, kind, file.load, file.onError, true);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const bodyRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = (): void => setBox({ width: el.clientWidth, height: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  const scale = kind === 'html' && zoom === 'fit' && box && box.width > 0 && box.width < FIT_PAGE_WIDTH
    ? box.width / FIT_PAGE_WIDTH
    : 1;
  const frameStyle: CSSProperties | undefined = scale < 1 && box
    ? { width: FIT_PAGE_WIDTH, height: box.height / scale, transform: `scale(${scale})`, transformOrigin: '0 0' }
    : undefined;
  const detectedKind = fileKind(file.name, file.mime).kind;
  const kindLabel = kind === 'image' && detectedKind === 'File' ? 'Image' : detectedKind;
  const subtitle = file.path ? `${kindLabel} · ${file.path}` : `${kindLabel} · Attached to this conversation`;
  return (
    <div className="html-panel">
      <div className="session-col-head session-folder-head html-panel-head">
        <span className="session-folder-titles">
          {below?.backLabel && (
            <button type="button" className="tdp-compact-back html-panel-back" onClick={back} aria-label={`Back to ${below.backLabel}`}>
              <LeftOutlined aria-hidden />
              <span className="tdp-compact-back-text">{below.backLabel}</span>
            </button>
          )}
          <span className="session-folder-title">{file.name}</span>
          <Tooltip content={subtitle} truncatedOnly>
            <span className="session-folder-workspace">{subtitle}</span>
          </Tooltip>
        </span>
        {kind === 'html' && (
          <Segmented
            size="small"
            className="html-panel-zoom"
            aria-label="Zoom"
            value={zoom}
            onValueChange={setZoom}
            options={[{ value: 'fit', label: 'Fit' }, { value: 'actual', label: '100%' }]}
          />
        )}
        <Tooltip side="bottom" content={`Download ${file.name}`}>
          <button type="button" className="session-kebab" aria-label={`Download ${file.name}`} disabled={data == null}
            onClick={() => data != null && savePreviewFile(data.blob, file.name)}>
            <DownloadOutlined />
          </button>
        </Tooltip>
        <Tooltip side="bottom" content={expanded ? 'Show the conversation' : 'Expand over the conversation'}>
          <button type="button" className={`session-kebab${expanded ? ' is-active' : ''}`}
            aria-label={expanded ? 'Show the conversation' : 'Expand over the conversation'} aria-pressed={expanded}
            onClick={() => onExpandedChange(!expanded)}>
            {expanded ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
          </button>
        </Tooltip>
        <Tooltip side="bottom" align="end" content="Close">
          <button type="button" className="session-kebab" aria-label="Close" onClick={onClose}>
            <CloseOutlined />
          </button>
        </Tooltip>
      </div>
      {data != null && <MissingStylesNote data={data} className="html-panel-styles-note" />}
      <div className="html-panel-body" ref={bodyRef} data-kind={kind} data-zoom={kind === 'html' ? zoom : undefined}>
        {data != null ? (
          <FilePreviewBody
            name={file.name}
            data={data}
            frameClassName="html-panel-page"
            frameStyle={kind === 'html' ? frameStyle : undefined}
            docClassName="file-panel-doc"
            stateClassName="html-panel-state"
          />
        ) : failed ? (
          <div className="html-panel-state">
            Couldn't load {file.name}.{' '}
            <Button size="small" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : (
          <div className="html-panel-state">Loading {file.name}…</div>
        )}
      </div>
    </div>
  );
}
