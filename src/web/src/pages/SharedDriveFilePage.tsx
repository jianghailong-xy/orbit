import { useEffect, useState } from 'react';
import { DownloadOutlined } from '@ant-design/icons';
import { sharedDriveFileUrl, type SharedDriveFile } from '../api';
import { PublicShell } from '../components/PublicShell';
import { LinkButton } from '../components/ui/Button';
import { formatSize, isPdf, PDF_PREVIEW_BYTES } from '../lib/drive';
import { useLocale } from '../lib/locale';
import { userFileUrl } from '../lib/userFile';
import './SharedDriveFilePage.css';

/**
 * `/s/<token>` for a Drive file link (docs/drive-technical-design.md §9): the file's name and size,
 * Download, and the file itself when the browser can show it as it is — a picture, a PDF in the browser's own
 * viewer, or a video in its own player. The bytes are the version the link was pinned to, served without a login.
 */
export function SharedDriveFilePage({ token, data }: { token: string; data: { root: SharedDriveFile } }) {
  const { t } = useLocale();
  const file = data.root;
  const url = sharedDriveFileUrl(token);
  return (
    <PublicShell
      crumbs={[{ label: file.name }]}
      live={false}
      actions={
        <LinkButton href={url} download={file.name} size="small" icon={<DownloadOutlined />}>
          {t('drive.sharedDownload')}
        </LinkButton>
      }
    >
      <div className="share-file">
        <h1 className="share-file-name">{file.name}</h1>
        <div className="share-file-size">{formatSize(file.sizeBytes)}</div>
        <FilePreview url={url} file={file} />
      </div>
    </PublicShell>
  );
}

function FilePreview({ url, file }: { url: string; file: SharedDriveFile }) {
  const { t } = useLocale();
  if (file.video) return <VideoPreview url={url} name={file.name} />;
  if (!file.preview) return <div className="share-file-none">{t('drive.sharedNoPreview')}</div>;
  if (!isPdf(file.name)) return <img className="share-file-picture" src={url} alt={file.name} />;
  if (file.sizeBytes > PDF_PREVIEW_BYTES) {
    return <div className="share-file-none">{t('drive.sharedTooLargeToPreview', { size: formatSize(file.sizeBytes) })}</div>;
  }
  return <PdfPreview url={url} name={file.name} />;
}

/**
 * A PDF in the browser's own viewer. The content route answers with `Content-Security-Policy: sandbox`, which keeps a
 * browser from showing a PDF framed straight from it, so the frame shows the same bytes from a blob: URL
 * (nginx.conf's frame-src admits it), as the Files page does.
 */
function PdfPreview({ url, name }: { url: string; name: string }) {
  const { t } = useLocale();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    let stale = false;
    void fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(res.statusText);
        return res.blob();
      })
      .then((blob) => userFileUrl(new Blob([blob], { type: 'application/pdf' })))
      .then((next) => {
        made = next;
        if (stale) URL.revokeObjectURL(next);
        else setSrc(next);
      })
      .catch(() => !stale && setFailed(true));
    return () => {
      stale = true;
      if (made?.startsWith('blob:')) URL.revokeObjectURL(made);
    };
  }, [url]);
  if (failed) return <div className="share-file-none">{t('drive.sharedPreviewLoadError')}</div>;
  if (!src) return <div className="share-file-none">{t('drive.sharedLoadingPreview')}</div>;
  return <iframe className="share-file-pdf" src={src} title={name} />;
}

/**
 * A video in the browser's own player (board drive-video-player 02, Q4 A), streamed from the content route in ranges.
 * One the browser can't decode (an .mkv in Safari) says so, and the Download above is the way to watch it.
 */
function VideoPreview({ url, name }: { url: string; name: string }) {
  const { t } = useLocale();
  const [failure, setFailure] = useState<'unplayable' | 'failed' | null>(null);
  if (failure === 'unplayable') {
    return <div className="share-file-none">{t('drive.sharedVideoUnplayable')}</div>;
  }
  if (failure === 'failed') return <div className="share-file-none">{t('drive.sharedVideoLoadError')}</div>;
  return (
    <video
      className="share-file-video"
      src={url}
      controls
      preload="metadata"
      playsInline
      aria-label={name}
      // 3 and 4 are MediaError's DECODE and SRC_NOT_SUPPORTED: the bytes came, and this browser can't play them.
      onError={(event) => setFailure([3, 4].includes(event.currentTarget.error?.code ?? 0) ? 'unplayable' : 'failed')}
    />
  );
}
