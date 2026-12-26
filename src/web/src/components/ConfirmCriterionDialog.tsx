import { useEffect, useRef, useState, type ClipboardEvent, type JSX } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { uploadAttachment } from '../api';
import { useLocale } from '../lib/locale';
import { inertObjectUrl, isRasterImage } from '../lib/userFile';
import { confirmCriterion } from '../lib/projectDone';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Textarea } from './ui/Textarea';

export interface ConfirmCriterionSubject {
  projectId: string;
  criterionId: string;
  ordinal: number;
  text: string;
  verificationMethod?: string | null;
  /** The revision the reader is looking at: a confirmation of wording that moved is refused. */
  revision?: number;
}

/**
 * The Confirm sheet (board 03 ④, Web dialog): the criterion and how it is checked on top, then the
 * optional "What did you check?" and one optional screenshot. The owner's door; the server keeps who
 * and when.
 */
export function ConfirmCriterionDialog({
  subject,
  open,
  onClose,
}: {
  subject: ConfirmCriterionSubject;
  open: boolean;
  onClose: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  // One optional screenshot (board 03 ④ D): uploaded when picked, dropped or pasted, so Confirm
  // sends only its id. The preview is the picked file itself.
  const [shot, setShot] = useState<{ id: string; preview: string } | null>(null);
  const [shotError, setShotError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.preview); }, [shot]);
  const upload = useMutation({
    mutationFn: async (file: File) => ({ id: (await uploadAttachment(file)).id, preview: inertObjectUrl(file) }),
    onSuccess: (uploaded) => { setShot(uploaded); setShotError(null); },
    onError: (error: Error) => setShotError(error.message),
  });
  const take = (files: FileList | null | undefined) => {
    const file = Array.from(files ?? [])[0];
    if (!file) return;
    if (!isRasterImage(file.type)) {
      setShotError(t('projects.confirmSheetNotAnImage'));
      return;
    }
    upload.mutate(file);
  };
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const images = Array.from(event.clipboardData?.files ?? []).filter((file) => isRasterImage(file.type));
    if (images.length === 0) return;
    event.preventDefault();
    upload.mutate(images[0]);
  };
  const confirm = useMutation({
    mutationFn: () => confirmCriterion(subject.projectId, subject.criterionId, {
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(subject.revision ? { revision: subject.revision } : {}),
      ...(shot ? { attachmentIds: [shot.id] } : {}),
    }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', subject.projectId] });
      setNote('');
      setShot(null);
      onClose();
    },
  });
  const busy = confirm.isPending || upload.isPending;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      width={520}
      className="confirm-criterion-dialog"
      title={t('projects.confirmSheetTitle', { n: String(subject.ordinal) })}
      footer={(
        <>
          <Button onClick={onClose} disabled={confirm.isPending}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={confirm.isPending} disabled={upload.isPending} onClick={() => confirm.mutate()}>
            {t('common.confirm')}
          </Button>
        </>
      )}
    >
      <div className="confirm-criterion-body" onPaste={onPaste}>
        <p className="confirm-criterion-text">
          {subject.text}
          {subject.verificationMethod ? (
            <span className="confirm-criterion-method"> {t('projects.confirmSheetHowChecked')} {subject.verificationMethod}</span>
          ) : null}
        </p>
        <label className="confirm-criterion-label">
          {t('projects.confirmSheetWhatChecked')} <span className="confirm-criterion-optional">{t('projects.confirmSheetOptional')}</span>
        </label>
        <Textarea
          aria-label={t('projects.confirmSheetWhatChecked')}
          placeholder={t('projects.confirmSheetPlaceholder')}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          autoSize={{ minRows: 2, maxRows: 6 }}
          disabled={confirm.isPending}
        />
        <label className="confirm-criterion-label">
          {t('projects.confirmSheetScreenshot')} <span className="confirm-criterion-optional">{t('projects.confirmSheetOptional')}</span>
        </label>
        {shot ? (
          <div className="confirm-criterion-shot">
            <img src={shot.preview} alt={t('projects.confirmSheetScreenshot')} />
            <Button size="small" variant="text" onClick={() => setShot(null)} disabled={confirm.isPending}>{t('projects.confirmSheetRemove')}</Button>
          </div>
        ) : (
          <button
            type="button"
            className="confirm-criterion-drop"
            aria-label={t('projects.confirmSheetAttach')}
            disabled={busy}
            onClick={() => picker.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); take(event.dataTransfer.files); }}
          >
            {upload.isPending ? t('projects.confirmSheetUploading') : (
              <>
                <span className="confirm-criterion-drop-action">+ {t('projects.confirmSheetAttach')}</span>
                <span className="confirm-criterion-drop-hint">{t('projects.confirmSheetDrop')}</span>
              </>
            )}
          </button>
        )}
        <input
          ref={picker}
          type="file"
          accept="image/*"
          hidden
          data-testid="confirm-criterion-file"
          onChange={(event) => { take(event.target.files); event.target.value = ''; }}
        />
        {shotError ? <Alert type="error" title={t('projects.confirmSheetNotUploaded')} description={shotError} /> : null}
        <p className="confirm-criterion-hint">{t('projects.confirmSheetFootnote')}</p>
        {confirm.error ? <Alert type="error" title={t('projects.confirmSheetNotRecorded')} description={confirm.error.message} /> : null}
      </div>
    </Dialog>
  );
}
