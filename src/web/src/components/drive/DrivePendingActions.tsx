import { useRef } from 'react';
import { useLocale, englishTranslator, type Translator } from '../../lib/locale';
import { cancelUpload, pauseUpload, resumeUpload, type DriveUpload } from '../../lib/driveUploads';
import { useToast } from '../../lib/toast';

/** What a pending row of the list says about its upload, at the list's scale. */
export function pendingStatus(upload: DriveUpload, t: Translator['t'] = englishTranslator.t): string {
  const percent = upload.size ? Math.floor((upload.sentBytes / upload.size) * 100) : 0;
  switch (upload.status) {
    case 'queued':
    case 'uploading':
      return t('drive.uploadStatusUploading', { percent: String(percent) });
    case 'paused':
      return upload.error
        ? t('drive.uploadStatusConnectionLostPercent', { percent: String(percent) })
        : t('drive.uploadStatusPaused', { percent: String(percent) });
    case 'needs-file':
      return t('drive.uploadStatusStopped', { percent: String(percent) });
    case 'failed':
      return upload.error ?? t('drive.uploadStatusFailed');
    case 'done':
      return t('drive.uploadStatusUploaded');
  }
}

/**
 * The controls of a pending row: Pause while it goes, Resume when paused, Choose file again when the page was reloaded and
 * the file must be picked once more, Retry when it failed, and Cancel. Uploads are resumable: a dropped connection or a
 * closed tab pauses rather than fails.
 */
export function DrivePendingActions({ upload }: { upload: DriveUpload }) {
  const { t } = useLocale();
  const picker = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const { key, status } = upload;
  return (
    <span className="files-pending-actions">
      {(status === 'uploading' || status === 'queued') && (
        <button type="button" onClick={() => pauseUpload(key)}>{t('drive.uploadPause')}</button>
      )}
      {status === 'paused' && <button type="button" onClick={() => resumeUpload(key, undefined, t)}>{t('drive.uploadResume')}</button>}
      {status === 'needs-file' && (
        <>
          <button type="button" onClick={() => picker.current?.click()}>{t('drive.uploadChooseAgain')}</button>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={t('drive.uploadPickAgainAria', { name: upload.name })}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              const refused = resumeUpload(key, file, t);
              if (refused) toast.warning(t('drive.failedResumeUpload'), refused);
            }}
          />
        </>
      )}
      {status === 'failed' && <button type="button" onClick={() => resumeUpload(key, undefined, t)}>{t('common.retry')}</button>}
      <button type="button" onClick={() => cancelUpload(key)}>{t('common.cancel')}</button>
    </span>
  );
}
