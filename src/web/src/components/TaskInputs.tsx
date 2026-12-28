import { DeleteOutlined, FileOutlined, PaperClipOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { deleteAttachment, fetchAttachmentObjectUrl, uploadAttachment } from '../api';
import { useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import { Button } from './ui/Button';
import { ImagePreview } from './ui/ImagePreview';
import { Popconfirm } from './ui/Popconfirm';

export interface TaskInput {
  id: string;
  mimeType: string;
  sizeBytes: number;
  fileName: string | null;
  createdAt: string;
}

const isImage = (mime: string) => mime.startsWith('image/');

/** Human-readable size. Kept local: one call site, and the exact rounding is cosmetic. */
const humanSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB`
  : `${bytes} B`;

/**
 * One input's thumbnail. The download route is bearer-guarded, so an `<img src>` pointed straight
 * at it would 401 — the parent fetches the bytes once as an object URL and shares it with the
 * full-screen preview.
 */
function InputThumbnail({ input, url }: { input: TaskInput; url: string | null }) {
  const { t } = useLocale();
  return url
    ? <img className="tdp-input-thumb" src={url} alt={input.fileName ?? t('projects.taskInputAttachment')} />
    : <div className="tdp-input-thumb tdp-input-thumb-empty" />;
}

/**
 * The files a task carries as INPUT to its work — a design mock, a spec PDF.
 *
 * These are not a conversation's images. A task outlives every session that runs it, so what is
 * listed here is a template: each dispatch copies it into that run's session, which is what makes
 * a retry or a successor see the same inputs the first run did. Removing one changes what FUTURE
 * runs are given and never reaches into a run that has started.
 */
export function TaskInputs({ taskId, inputs }: { taskId: string; inputs: TaskInput[] }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['task', taskId] });

  const upload = useMutation({
    mutationFn: (file: File) => uploadAttachment(file, undefined, taskId),
    onSuccess: invalidate,
    onError: (e: Error) => toast.error(t('projects.taskInputUploadFailed'), e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteAttachment(id),
    onSuccess: invalidate,
    onError: (e: Error) => toast.error(t('projects.taskInputRemoveFailed'), e.message),
  });
  // Each file picked or dropped on the button is its own upload, so each failure is its own toast.
  const picker = useRef<HTMLInputElement>(null);
  const add = (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) upload.mutate(file);
  };

  const imageInputs = inputs.filter((input) => isImage(input.mimeType));
  const imageIdsKey = imageInputs.map((input) => input.id).join('\0');
  const [urls, setUrls] = useState<Record<string, string>>({});
  const urlsRef = useRef<Record<string, string>>({});
  const inflightRef = useRef<Set<string>>(new Set());
  const activeIdsRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);
  const [preview, setPreview] = useState<{ index: number; origin: { x: number; y: number } | null } | null>(null);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      for (const u of Object.values(urlsRef.current)) URL.revokeObjectURL(u);
      urlsRef.current = {};
      inflightRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const active = new Set(imageIdsKey ? imageIdsKey.split('\0') : []);
    activeIdsRef.current = active;

    let removed = false;
    for (const [id, u] of Object.entries(urlsRef.current)) {
      if (!active.has(id)) {
        URL.revokeObjectURL(u);
        delete urlsRef.current[id];
        removed = true;
      }
    }
    if (removed) setUrls({ ...urlsRef.current });

    for (const id of active) {
      if (urlsRef.current[id] || inflightRef.current.has(id)) continue;
      inflightRef.current.add(id);
      fetchAttachmentObjectUrl(id).then((u) => {
        inflightRef.current.delete(id);
        // The unmount or removal may win the race with the fetch; revoking then keeps a
        // navigated-away panel from leaking one object URL per design mock it had shown.
        if (unmountedRef.current || !activeIdsRef.current.has(id)) {
          URL.revokeObjectURL(u);
          return;
        }
        urlsRef.current[id] = u;
        setUrls((prev) => ({ ...prev, [id]: u }));
      }).catch(() => {
        inflightRef.current.delete(id);
        /* a thumbnail that will not load is not worth a toast */
      });
    }
  }, [imageIdsKey]);

  return (
    <section className="tdp-section">
      <div className="tdp-section-title">{t('projects.taskInputsTitle', { count: String(inputs.length) })}</div>
      <div className="tdp-muted tdp-input-hint">
        {t('projects.taskInputsHint')}
      </div>
      {inputs.length > 0 && (
        <div className="tdp-input-list">
          {inputs.map((input) => (
            <div className="tdp-input" key={input.id}>
              {isImage(input.mimeType) ? (
                <button
                  type="button"
                  className="tdp-input-preview"
                  onClick={(e) => {
                    const thumb = e.currentTarget.querySelector('.tdp-input-thumb');
                    const rect = (thumb ?? e.currentTarget).getBoundingClientRect();
                    const origin = rect.width > 0 || rect.height > 0
                      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
                      : null;
                    const index = imageInputs.findIndex((i) => i.id === input.id);
                    if (index >= 0) setPreview({ index, origin });
                  }}
                >
                  <InputThumbnail input={input} url={urls[input.id] ?? null} />
                  <div className="tdp-input-meta">
                    <div className="tdp-input-name">{input.fileName ?? input.mimeType}</div>
                    <div className="tdp-muted">{humanSize(input.sizeBytes)}</div>
                  </div>
                </button>
              ) : (
                <>
                  <FileOutlined className="tdp-input-icon" />
                  <div className="tdp-input-meta">
                    <div className="tdp-input-name">{input.fileName ?? input.mimeType}</div>
                    <div className="tdp-muted">{humanSize(input.sizeBytes)}</div>
                  </div>
                </>
              )}
              <Popconfirm
                title={t('projects.taskInputRemoveTitle')}
                description={t('projects.taskInputRemoveDetail')}
                confirmText={t('projects.taskRemove')}
                onConfirm={() => remove.mutate(input.id)}
                trigger={<Button variant="text" size="small" icon={<DeleteOutlined />} aria-label={t('projects.taskInputRemove')} />}
              />
            </div>
          ))}
        </div>
      )}
      {imageInputs.length > 0 && (
        <ImagePreview
          open={preview !== null}
          onClose={() => setPreview(null)}
          items={imageInputs.map((item) => ({
            src: urls[item.id],
            alt: item.fileName ?? item.mimeType,
          }))}
          current={preview ? Math.min(preview.index, imageInputs.length - 1) : 0}
          onCurrentChange={(index) => setPreview((cur) => (cur ? { ...cur, index } : null))}
          group={imageInputs.length > 1}
          origin={preview?.origin ?? null}
        />
      )}
      {/* The bytes go through `uploadAttachment` (multipart + bearer). Files dropped on the button
          are taken too, as the upload control here always did. */}
      <span
        className="tdp-input-add"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          add(e.dataTransfer.files);
        }}
      >
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            add(e.target.files);
            // Cleared, so picking the same file again is a new upload rather than no change.
            e.target.value = '';
          }}
        />
        <Button size="small" icon={<PaperClipOutlined />} loading={upload.isPending} onClick={() => picker.current?.click()}>
          {t('projects.taskInputAdd')}
        </Button>
      </span>
    </section>
  );
}
