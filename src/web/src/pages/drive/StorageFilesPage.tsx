import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import {
  FileImageOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileZipOutlined,
  LeftOutlined,
  MoreOutlined,
  PushpinFilled,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { formatUiDate, formatUiNumber, type UiLanguage } from '@orbit/shared';
import { SettingsCard, SettingsHeader, SettingsSection } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Menu, type MenuItem } from '../../components/ui/Menu';
import { Segmented } from '../../components/ui/Segmented';
import { Tooltip } from '../../components/ui/Tooltip';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { deleteAttachmentEverywhere, fetchAttachmentObjectUrl, setAttachmentPinned } from '../../api';
import {
  storedFilesQuery,
  type StorageScope,
  type StoredFile,
  type StoredFilesOrder,
} from '../../lib/queries';
import { formatFileSize } from '../../lib/worktreeFile';
import { evidenceExpiryDate, evidenceFileExpires } from '../../lib/evidenceFiles';
import { englishTranslator, useLocale, type Translator } from '../../lib/locale';
import { saveUserFile } from '../../lib/userFile';
import { useToast } from '../../lib/toast';
import { encodeId } from '../../lib/idCodec';
import { weekLabel } from './StoragePage';

type TranslateFn = Translator['t'];
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : englishTranslator.t);
const pickLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

function fileIcon(type: string) {
  if (type.startsWith('image/')) return <FileImageOutlined />;
  if (type.startsWith('video/')) return <VideoCameraOutlined />;
  if (type === 'application/pdf') return <FilePdfOutlined />;
  if (type === 'application/zip' || type === 'application/gzip') return <FileZipOutlined />;
  if (type.startsWith('text/') || type === 'application/json') return <FileTextOutlined />;
  return <FileOutlined />;
}

const fileNameOf = (file: StoredFile, t?: TranslateFn): string =>
  file.fileName ?? pickT(t)('settings.storageFilesPastedImage');

/** How long the file stays, in the words the evidence card uses. */
export function storedFileKeep(file: StoredFile, t?: TranslateFn): string {
  const tr = pickT(t);
  if (file.expiredAt) return tr('settings.storageFilesExpiredOn', { date: evidenceExpiryDate(file.expiredAt) });
  if (file.pinnedAt) return tr('settings.storageFilesPinned');
  if (file.heldBy === 'EVIDENCE') return tr('settings.storageFilesKeptByEvidence');
  if (file.heldBy === 'CONVERSATION') return tr('settings.storageFilesKeptWithSession');
  if (file.expiresAt) return evidenceFileExpires(file.expiresAt);
  return file.source === 'task-input' ? tr('settings.storageFilesKeptWithTask') : tr('settings.storageFilesKeptWithSession');
}

/** Why Delete is not offered, or null where it is. */
export function storedFileCannotDelete(file: StoredFile, t?: TranslateFn): string | null {
  const tr = pickT(t);
  if (file.expiredAt) return tr('settings.storageFilesCannotDeleteExpired');
  if (file.heldBy === 'EVIDENCE') return tr('settings.storageFilesCannotDeleteEvidence');
  if (file.heldBy === 'CONVERSATION') return tr('settings.storageFilesCannotDeleteConversation');
  return null;
}

/** The grey line under a file: where it is, when it came, how long it stays, and whether other places keep it too. */
export function storedFileFacts(
  file: StoredFile,
  kind: StorageScope['kind'],
  t?: TranslateFn,
  locale?: UiLanguage,
): string {
  const tr = pickT(t);
  const lang = pickLocale(locale);
  const added = tr('settings.storageFilesAddedOn', {
    date: formatUiDate(new Date(file.createdAt), lang, { month: 'short', day: 'numeric' }),
  });
  const also = file.alsoIn > 0 ? tr('settings.storageFilesAlsoIn', { count: file.alsoIn }) : null;
  return [kind === 'tasks' ? null : file.taskTitle, file.sessionTitle, added, storedFileKeep(file, tr), also]
    .filter(Boolean)
    .join(' · ');
}

/** What the delete's confirmation says it does. */
export function storedFileDeleteDescription(file: StoredFile, t?: TranslateFn): string {
  const tr = pickT(t);
  const size = formatFileSize(file.sizeBytes);
  return file.alsoIn === 0
    ? tr('settings.storageFilesDeleteThis', { size })
    : tr('settings.storageFilesDeleteEverywhere', { count: file.alsoIn, size });
}

function FileRow({
  file,
  kind,
  onDelete,
  onPin,
  onDownload,
  onSession,
}: {
  file: StoredFile;
  kind: StorageScope['kind'];
  onDelete: (file: StoredFile) => void;
  onPin: (file: StoredFile) => void;
  onDownload: (file: StoredFile) => void;
  onSession: (sessionId: string) => void;
}) {
  const { t, resolved } = useLocale();
  const name = fileNameOf(file, t);
  const blocked = storedFileCannotDelete(file, t);
  const sessionId = file.sessionId;
  const items: MenuItem[] = [
    ...(file.expiredAt ? [] : [{ key: 'download', label: t('settings.storageFilesDownload'), onSelect: () => onDownload(file) }]),
    ...(file.source === 'upload' && !file.expiredAt && file.heldBy !== 'EVIDENCE'
      ? [{ key: 'pin', label: file.pinnedAt ? t('settings.storageFilesUnpin') : t('settings.storageFilesPin'), onSelect: () => onPin(file) }]
      : []),
    ...(sessionId ? [{ key: 'session', label: t('settings.storageFilesGoToSession'), onSelect: () => onSession(sessionId) }] : []),
    { type: 'separator', key: 'separator' },
    {
      key: 'delete',
      label: blocked ? (
        <span className="storage-menu-blocked">
          {t('settings.storageFilesDeleteEllipsis')}
          <span className="storage-menu-why">{blocked}</span>
        </span>
      ) : (
        t('settings.storageFilesDeleteEllipsis')
      ),
      textValue: t('common.delete'),
      danger: blocked === null,
      disabled: blocked !== null,
      onSelect: () => onDelete(file),
    },
  ];
  return (
    <div className="settings-row storage-file-row" data-file-id={file.id}>
      <span className="storage-file-icon">{fileIcon(file.mimeType)}</span>
      <div className="settings-row-text">
        <div className="settings-row-title storage-file-name">
          <Tooltip content={name} truncatedOnly>
            <span className="storage-file-name-text">{name}</span>
          </Tooltip>
          {file.pinnedAt && <PushpinFilled className="storage-file-pin" aria-label={t('settings.storageFilesPinned')} />}
        </div>
        {file.label && <div className="settings-row-description storage-file-label">{file.label}</div>}
        <div className="storage-file-facts">{storedFileFacts(file, kind, t, resolved)}</div>
      </div>
      <div className="settings-row-control storage-file-control">
        <span className="settings-storage-size">{formatFileSize(file.sizeBytes)}</span>
        <Menu
          align="end"
          items={items}
          trigger={<Button size="small" variant="text" icon={<MoreOutlined />} aria-label={t('settings.storageFilesMoreFor', { name })} />}
        />
      </div>
    </div>
  );
}

/** Settings → Storage → one project, task or week: the files its row counts, each once, largest first. */
export function StorageFilesPage() {
  const params = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { t, resolved } = useLocale();
  const kind: StorageScope['kind'] = params.kind === 'tasks' || params.kind === 'weeks' ? params.kind : 'projects';
  const scope: StorageScope = { kind, id: params.id ?? '' };
  const [order, setOrder] = useState<StoredFilesOrder>('size');
  const { data, isError, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(storedFilesQuery(scope, order));
  const [confirm, holder] = useConfirm();
  const first = data?.pages[0];
  const files = data?.pages.flatMap((page) => page.files) ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: ['attachments', 'usage'] });
  const remove = (file: StoredFile) => {
    void confirm({
      title: t('settings.storageFilesDeleteTitle', { name: fileNameOf(file, t) }),
      description: storedFileDeleteDescription(file, t),
      confirmText: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await deleteAttachmentEverywhere(file.id);
        await refresh();
      },
    });
  };
  const pin = (file: StoredFile) => {
    setAttachmentPinned(file.id, !file.pinnedAt)
      .then(refresh)
      .catch((error: Error) =>
        toast.error(file.pinnedAt ? t('settings.storageFilesUnpinFailed') : t('settings.storageFilesPinFailed'), error.message),
      );
  };
  const download = (file: StoredFile) => {
    fetchAttachmentObjectUrl(file.id)
      .then((url) => saveUserFile(url, fileNameOf(file, t)))
      .catch((error: Error) => toast.error(t('settings.storageFilesDownloadFailed'), error.message));
  };
  const title = first
    ? kind === 'weeks'
      ? t('settings.storageFilesWeekOf', { week: weekLabel(first.title, resolved) })
      : first.title
    : isError
      ? t('settings.pageStorage')
      : '…';
  return (
    <div className="settings-page storage-files-page">
      <button type="button" className="settings-back storage-files-back" onClick={() => navigate('/settings/storage')}>
        <LeftOutlined />
        <span>{t('settings.pageStorage')}</span>
      </button>
      <SettingsHeader
        title={title}
        description={
          first
            ? t('settings.storageFilesSummary', {
                size: formatFileSize(first.totalBytes),
                count: first.fileCount,
                formatted: formatUiNumber(first.fileCount, resolved),
              })
            : isError
              ? t('settings.storageFilesLoadError')
              : undefined
        }
      />
      {first && first.fileCount > 0 && (
        <SettingsSection
          title={t('settings.storageFilesSectionDrive')}
          action={
            <Segmented
              size="small"
              value={order}
              onValueChange={setOrder}
              aria-label={t('settings.storageFilesOrderAria')}
              options={[
                { value: 'size', label: t('settings.storageFilesOrderLargest') },
                { value: 'newest', label: t('settings.storageFilesOrderNewest') },
              ]}
            />
          }
        >
          <SettingsCard>
            {files.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                kind={kind}
                onDelete={remove}
                onPin={pin}
                onDownload={download}
                onSession={(id) => navigate(`/sessions/${encodeId(id)}`)}
              />
            ))}
          </SettingsCard>
          {hasNextPage && (
            <div className="storage-files-more">
              <Button size="small" loading={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                {t('settings.storageFilesShowMore')}
              </Button>
            </div>
          )}
        </SettingsSection>
      )}
      {first && first.fileCount === 0 && <p className="storage-files-empty">{t('settings.storageFilesEmpty')}</p>}
      {holder}
    </div>
  );
}
