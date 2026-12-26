import { useEffect, useState, type ReactNode } from 'react';
import { DownloadOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionChangedFile, SessionFilePatch } from '../api';
import { useLocale } from '../lib/locale';
import { worktreeFileQuery } from '../lib/queries';
import { inertObjectUrl, saveUserFile } from '../lib/userFile';
import {
  fileDeleted,
  formatFileSize,
  imageUnreadable,
  isDrawableImage,
  worktreeFileFailure,
  type WorktreeFileFailure,
} from '../lib/worktreeFile';
import { Button } from './ui/Button';
import { ImagePreview } from './ui/ImagePreview';
import { Tooltip } from './ui/Tooltip';

/**
 * A binary file in the diff drawer. Git has no patch for it, so the pane shows the file itself, read
 * from the session's worktree by its runner (GET /sessions/:id/worktree-file), as the native clients'
 * WorktreeFilePreview does: a picture is drawn, fitted to the pane and opening in the full-screen
 * viewer when pressed; anything else is offered as a download. What is read is the file as it is now,
 * not a before/after pair: a modified picture shows its current version.
 *
 * Blur-up: when the stored diff carries the runner's tiny copy of the picture (`patch.preview`), it is
 * drawn blurred at the picture's own size the moment the file opens, and the picture replaces it once
 * painted (docs/mocks/worktree-file-preview-web, 02-blur-up).
 *
 * `head` is the pane head's start (file nav and path); the kind, size and Download follow it.
 */
export function WorktreeFilePreview({
  sessionId,
  file,
  patch,
  head,
}: {
  sessionId: string;
  file: SessionChangedFile;
  /** The file's entry in the stored diff: for a picture, the runner's blur-up placeholder and size. */
  patch?: SessionFilePatch;
  head: ReactNode;
}) {
  const { t } = useLocale();
  const name = file.path.slice(file.path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const kind = dot > 0 ? name.slice(dot + 1).toUpperCase() : t('projects.worktreeFileKind');
  const deleted = (file.status || '').toUpperCase().startsWith('D');
  const image = isDrawableImage(file.path);
  const qc = useQueryClient();
  const query = worktreeFileQuery(sessionId, file.path);
  // Only a picture is read on opening: the drawer has something to draw with it. Anything else is
  // read when Download is pressed.
  const q = useQuery({ ...query, enabled: image && !deleted });
  const url = useObjectUrl(q.data);
  // Blur-up: the runner's tiny placeholder, drawn blurred at the picture's own size from the moment
  // the file opens, until the picture itself has been painted over it. Once painted it stays gone: a
  // later read of the same file (a turn's end refreshes it) swaps one sharp picture for another.
  const placeholder =
    image && !deleted && patch?.preview && patch.width && patch.height
      ? { src: patch.preview, width: patch.width, height: patch.height }
      : null;
  const [painted, setPainted] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const dims = size ?? placeholder;
  const [broken, setBroken] = useState(false);
  // Decode the bytes once more off-screen: it gives the pixel size for the head, and says when bytes
  // that came back are not a picture after all.
  useEffect(() => {
    setSize(null);
    setBroken(false);
    if (!url) return;
    let live = true;
    const probe = new Image();
    probe.onload = () => live && setSize({ width: probe.naturalWidth, height: probe.naturalHeight });
    probe.onerror = () => live && setBroken(true);
    probe.src = url;
    return () => {
      live = false;
    };
  }, [url]);
  const [viewer, setViewer] = useState<{ x: number; y: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailure, setSaveFailure] = useState<WorktreeFileFailure | null>(null);
  const download = async (): Promise<void> => {
    if (q.data) return saveBlob(q.data, name);
    setSaving(true);
    setSaveFailure(null);
    try {
      saveBlob(await qc.fetchQuery(query), name);
    } catch (error) {
      setSaveFailure(worktreeFileFailure(error, t));
    } finally {
      setSaving(false);
    }
  };
  const bytes = q.data?.size;
  return (
    <>
      <div className="wt-diff-pane-head wt-preview-head">
        {head}
        <span className="wt-preview-meta">
          <span className="wt-preview-kind">{kind}</span>
          {dims && (
            <span>
              {dims.width} × {dims.height}
            </span>
          )}
          {dims && bytes != null && <span aria-hidden="true">·</span>}
          {bytes != null && <span>{formatFileSize(bytes)}</span>}
        </span>
        {image && !deleted && !(q.error && !q.data) && (
          <Button size="small" icon={<DownloadOutlined />} disabled={!q.data} onClick={() => void download()}>
            {t('projects.worktreeFileDownload')}
          </Button>
        )}
      </div>
      {deleted ? (
        <FileState failure={fileDeleted(t)} />
      ) : !image ? (
        <div className="wt-preview-state">
          <div className="wt-preview-state-title">{t('projects.worktreeFileNoPreview')}</div>
          <div className="wt-preview-state-detail">
            {t('projects.worktreeFileNoPreviewDetail')}
          </div>
          <Button variant="primary" icon={<DownloadOutlined />} loading={saving} onClick={() => void download()}>
            {t('projects.worktreeFileDownload')}
          </Button>
          {saveFailure && (
            <div className="wt-preview-state-error">
              {t('projects.worktreeFileFailure', { title: saveFailure.title, detail: saveFailure.detail })}
            </div>
          )}
        </div>
      ) : (url && !broken) || (placeholder && !url && !q.error) ? (
        <div className="wt-preview-body">
          <Tooltip content={t('projects.worktreeFileOpenInViewer')}>
          <button
            type="button"
            className="wt-preview-img"
            disabled={!url}
            aria-label={t('projects.worktreeFileOpen', { name })}
            onClick={(e) => {
              // The viewer grows from where the picture was pressed: a tall board's middle is often
              // off screen. Enter or Space has no pointer, so it grows from the middle.
              const r = e.currentTarget.getBoundingClientRect();
              setViewer(e.detail > 0 ? { x: e.clientX, y: e.clientY } : { x: r.x + r.width / 2, y: r.y + r.height / 2 });
            }}
          >
            {url && (
              <img src={url} alt={name} width={dims?.width} height={dims?.height} onLoad={() => setPainted(true)} />
            )}
            {placeholder && !painted && (
              <>
                <img className="wt-preview-blur" src={placeholder.src} alt="" aria-hidden="true"
                  width={placeholder.width} height={placeholder.height} />
                <span className="wt-preview-loading">{t('projects.worktreeFileLoadingFull')}</span>
              </>
            )}
          </button>
          </Tooltip>
          {url && (
            <ImagePreview
              open={viewer != null}
              onClose={() => setViewer(null)}
              items={[{ src: url, alt: name }]}
              origin={viewer}
            />
          )}
        </div>
      ) : broken ? (
        <FileState failure={imageUnreadable(t)} onRetry={() => void q.refetch()} />
      ) : q.error ? (
        <FileState failure={worktreeFileFailure(q.error, t)} onRetry={() => void q.refetch()} />
      ) : (
        <div className="wt-diff-empty">{t('projects.worktreeFileLoading')}</div>
      )}
    </>
  );
}

function FileState({ failure, onRetry }: { failure: WorktreeFileFailure; onRetry?: () => void }) {
  const { t } = useLocale();
  return (
    <div className="wt-preview-state">
      <div className="wt-preview-state-title">{failure.title}</div>
      <div className="wt-preview-state-detail">{failure.detail}</div>
      {failure.canRetry && onRetry && (
        <Button size="small" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}

/** An object URL for the blob while it is shown, revoked when the blob changes or the pane goes. */
function useObjectUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const made = inertObjectUrl(blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  return url;
}

/** Hand the bytes to the browser as a download under the file's own name. */
function saveBlob(blob: Blob, name: string): void {
  saveUserFile(inertObjectUrl(blob), name);
}
