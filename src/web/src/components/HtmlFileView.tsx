import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  CloseOutlined,
  DownloadOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  LeftOutlined,
} from '@ant-design/icons';
import type { HtmlFileRequest } from '../lib/htmlFilePanel';
import { inertObjectUrl, saveUserFile } from '../lib/userFile';
import { Button } from './ui/Button';
import { Segmented } from './ui/Segmented';
import { Tooltip } from './ui/Tooltip';

/**
 * An HTML file from a reply, drawn with its own scripts running: an agent's mock board builds itself with
 * them, and a frame of this page's own making (srcdoc) would hold it to this page's policy, which runs no
 * inline script. HTML_FRAME_URL's policy puts it in an origin of its own (nginx.conf), and so does the
 * frame's sandbox. It says when it is ready, and is then sent the page.
 */
const HTML_FRAME_URL = '/html-frame.html';

/** The file's text, read while `active`, again when `key` changes and on `retry`. */
export function useHtmlText(
  key: string,
  load: () => Promise<string>,
  onError: ((error: unknown) => void) | undefined,
  active: boolean,
): { html: string | null; failed: boolean; retry: () => void } {
  const [page, setPage] = useState<{ key: string; html: string } | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef({ load, onError });
  loadRef.current = { load, onError };
  useEffect(() => {
    if (!active) return;
    let live = true;
    setPage(null);
    loadRef.current.load()
      .then(async (url) => {
        try {
          const html = await (await fetch(url)).text();
          if (live) setPage({ key, html });
        } finally {
          URL.revokeObjectURL(url);
        }
      })
      .catch((error: unknown) => {
        if (!live) return;
        setPage('failed');
        loadRef.current.onError?.(error);
      });
    return () => {
      live = false;
    };
  }, [key, active, attempt]);
  return {
    html: page && page !== 'failed' && page.key === key ? page.html : null,
    failed: page === 'failed',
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

export function saveHtml(html: string, name: string): void {
  saveUserFile(inertObjectUrl(new Blob([html], { type: 'text/html' })), name);
}

/** The width a page is laid out at before Fit scales it down to the panel: a desktop window's. */
export const FIT_PAGE_WIDTH = 1440;

type Zoom = 'fit' | 'actual';

/**
 * The file in the right panel (docs/mocks/html-preview-panel): the project column's head (title, a grey line
 * naming the file, icon buttons), "‹ project" when it took the project page's place, and the page under it.
 * Fit lays the page out at FIT_PAGE_WIDTH and scales it to the panel, so a board drawn for a desktop keeps
 * its shape; 100% draws it at the panel's own width, 1:1.
 */
export function HtmlFilePanel({
  file,
  back,
  onClose,
  expanded,
  onExpandedChange,
}: {
  file: HtmlFileRequest;
  back: { label: string; onBack: () => void } | null;
  onClose: () => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const { html, failed, retry } = useHtmlText(file.key, file.load, file.onError, true);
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
  const scale = zoom === 'fit' && box && box.width > 0 && box.width < FIT_PAGE_WIDTH ? box.width / FIT_PAGE_WIDTH : 1;
  const frameStyle: CSSProperties | undefined = scale < 1 && box
    ? { width: FIT_PAGE_WIDTH, height: box.height / scale, transform: `scale(${scale})`, transformOrigin: '0 0' }
    : undefined;
  const subtitle = file.path ? `HTML · ${file.path}` : 'HTML · Attached to this conversation';
  return (
    <div className="html-panel">
      <div className="session-col-head session-folder-head html-panel-head">
        <span className="session-folder-titles">
          {back && (
            <button type="button" className="tdp-compact-back html-panel-back" onClick={back.onBack} aria-label={`Back to ${back.label}`}>
              <LeftOutlined aria-hidden />
              <span className="tdp-compact-back-text">{back.label}</span>
            </button>
          )}
          <span className="session-folder-title">{file.name}</span>
          <Tooltip content={subtitle} truncatedOnly>
            <span className="session-folder-workspace">{subtitle}</span>
          </Tooltip>
        </span>
        <Segmented
          size="small"
          className="html-panel-zoom"
          aria-label="Zoom"
          value={zoom}
          onValueChange={setZoom}
          options={[{ value: 'fit', label: 'Fit' }, { value: 'actual', label: '100%' }]}
        />
        <Tooltip side="bottom" content={`Download ${file.name}`}>
          <button type="button" className="session-kebab" aria-label={`Download ${file.name}`} disabled={html == null}
            onClick={() => html != null && saveHtml(html, file.name)}>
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
      <div className="html-panel-body" ref={bodyRef} data-zoom={zoom}>
        {html != null ? (
          <HtmlFrame html={html} title={file.name} className="html-panel-page" style={frameStyle} />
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
