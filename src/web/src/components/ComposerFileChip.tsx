import { useEffect, useState, type ReactNode } from 'react';
import { CaretRightFilled, CloseOutlined, LoadingOutlined } from '@ant-design/icons';
import { fileKind } from '../lib/fileKind';
import { useLocale } from '../lib/locale';
import { playableVideoBlobUrl } from '../lib/userFile';
import { Dialog } from './ui/Dialog';
import { Tooltip } from './ui/Tooltip';

/**
 * A file staged in the composer, as tall as a picture's thumbnail (docs/mocks/composer-attachment-consistency, option A):
 * a video this browser can draw is a tile of its first frame, which plays when pressed; any other file is a card — its
 * kind's icon, its name, and its size or what is happening to it.
 */
export function ComposerFileChip({ file, name, mime, size, uploading, onRemove }: {
  /** The picked bytes; absent for a file handed back out of a sent message. */
  file?: File;
  name: string;
  mime: string;
  /** The size as it is written, when it is known. */
  size?: string;
  uploading: boolean;
  onRemove: () => void;
}): ReactNode {
  const { t } = useLocale();
  const video = useDrawableVideo(file, mime);
  const [playing, setPlaying] = useState(false);
  if (video) {
    return (
      <span className="composer-pill composer-attach">
        <Tooltip content={size ? `${name} · ${size}` : name}>
          <button type="button" className="composer-attach-video" aria-label={t('sessions.composerPlayNamed', { name })} onClick={() => setPlaying(true)}>
            {/* The fragment makes iOS Safari paint a frame before anything plays. */}
            <video className="composer-attach-thumb" src={`${video}#t=0.001`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} />
            {!uploading && <CaretRightFilled className="composer-attach-play" />}
          </button>
        </Tooltip>
        {uploading && <span className="composer-attach-spin"><LoadingOutlined spin /></span>}
        <button type="button" className="composer-attach-remove" onClick={onRemove} aria-label={t('sessions.composerRemoveVideo')}>
          <CloseOutlined />
        </button>
        <Dialog open={playing} title={name} width={720} onClose={() => setPlaying(false)}>
          <video className="composer-video-player" src={video} controls autoPlay playsInline />
        </Dialog>
      </span>
    );
  }
  const kind = fileKind(name, mime);
  return (
    <span className="composer-pill composer-file is-card">
      <span className={`chat-file-icon is-${kind.tone}`} aria-hidden>{kind.badge}</span>
      <span className="composer-file-text">
        <Tooltip content={name} truncatedOnly>
          <span className="composer-file-name">{name}</span>
        </Tooltip>
        <span className="composer-file-size">
          {uploading ? <><LoadingOutlined spin /> {t('sessions.composerUploading')}</> : size ?? kind.kind}
        </span>
      </span>
      <button type="button" className="composer-attach-remove" onClick={onRemove} aria-label={t('sessions.composerRemoveFile')}>
        <CloseOutlined />
      </button>
    </span>
  );
}

/** An object URL for a picked video, once this browser has decoded a frame of it; null for anything else. */
function useDrawableVideo(file: File | undefined, mime: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    const made = playableVideoBlobUrl(file, mime);
    if (!made) return;
    const probe = document.createElement('video');
    probe.muted = true;
    probe.playsInline = true;
    probe.preload = 'auto';
    probe.onloadeddata = () => { if (probe.videoWidth > 0) setUrl(made); };
    probe.src = made;
    return () => {
      probe.onloadeddata = null;
      probe.removeAttribute('src');
      setUrl(null);
      URL.revokeObjectURL(made);
    };
  }, [file, mime]);
  return url;
}
