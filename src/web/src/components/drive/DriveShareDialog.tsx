import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { WarningFilled } from '@ant-design/icons';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { copyText } from '../../lib/clipboard';
import {
  checkDriveShare,
  formatSize,
  messageOf,
  shareDriveFile,
  stopSharing,
  type DriveEntry,
  type DriveShareLink,
  type DriveShareWarning,
} from '../../lib/drive';
import { englishTranslator, useLocale, type Translator } from '../../lib/locale';
import { publicLinkUrl } from '../../lib/shareLinks';
import { useToast } from '../../lib/toast';

/** "an AWS access key id" → "An AWS access key id": the scan names the shape the way a sentence would. */
const shapeLabel = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

/** Said whenever the scan stopped before the end of the file (25 MiB or 20 s, §9). */
export const partialNote = (checkedBytes: number, t: Translator['t'] = englishTranslator.t) =>
  t('drive.sharePartialNote', { size: formatSize(checkedBytes) });

type Phase =
  | { at: 'checking' }
  | { at: 'warn'; warnings: DriveShareWarning[]; partial: boolean; checkedBytes: number }
  | { at: 'sharing' }
  | { at: 'shared'; link: DriveShareLink; partial: boolean; checkedBytes: number }
  | { at: 'failed'; message: string };

/**
 * Share one drive file (board 02-web frame 5, D18): only the owner, from the Files page, one file at a time. The file is
 * checked for secrets first; what the check finds is named, shape and line, and the owner may still share. When it finds
 * nothing, the link is made at once. `existing` is the file's open link: when it already pins the current version the
 * dialog only shows it; when it pins an earlier one, sharing checks again and moves it to the current version.
 */
export function DriveShareDialog({
  file,
  existing,
  onClose,
}: {
  file: DriveEntry;
  existing: DriveShareLink | null;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const client = useQueryClient();
  const toast = useToast();
  const showOnly = existing != null && existing.root.pinnedIsCurrent;
  const [phase, setPhase] = useState<Phase>(
    showOnly ? { at: 'shared', link: existing!, partial: false, checkedBytes: 0 } : { at: 'checking' },
  );
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const share = async (partial: boolean, checkedBytes: number) => {
    setPhase({ at: 'sharing' });
    try {
      const answer = await shareDriveFile(file.id);
      await client.invalidateQueries({ queryKey: ['drive', 'share-links'] });
      if (alive.current) {
        setPhase({
          at: 'shared',
          link: answer.link,
          partial: partial || answer.partial,
          checkedBytes: answer.partial ? answer.checkedBytes : checkedBytes,
        });
      }
    } catch (error) {
      if (alive.current) setPhase({ at: 'failed', message: messageOf(error) });
    }
  };

  useEffect(() => {
    if (showOnly) return;
    let stale = false;
    void (async () => {
      try {
        const check = await checkDriveShare(file.id);
        if (stale) return;
        if (check.warnings.length > 0) {
          setPhase({ at: 'warn', warnings: check.warnings, partial: check.partial, checkedBytes: check.checkedBytes });
        } else {
          await share(check.partial, check.checkedBytes);
        }
      } catch (error) {
        if (!stale) setPhase({ at: 'failed', message: messageOf(error) });
      }
    })();
    return () => {
      stale = true;
    };
    // One check per opening.
  }, []);

  const stop = async (link: DriveShareLink) => {
    try {
      await stopSharing(link.id);
      await client.invalidateQueries({ queryKey: ['drive', 'share-links'] });
      toast.success(t('drive.stoppedSharing'), file.name);
      onClose();
    } catch (error) {
      toast.error(t('drive.failedStopSharing'), messageOf(error));
    }
  };

  const footer =
    phase.at === 'warn' ? (
      <>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button
          variant="primary"
          className="files-share-anyway"
          onClick={() => void share(phase.partial, phase.checkedBytes)}
        >
          {t('drive.shareAnyway')}
        </Button>
      </>
    ) : phase.at === 'shared' ? (
      <>
        <Button danger variant="text" onClick={() => void stop(phase.link)}>
          {t('drive.stopSharing')}
        </Button>
        <Button variant="primary" onClick={onClose}>
          {t('common.done')}
        </Button>
      </>
    ) : (
      <Button onClick={onClose}>{phase.at === 'failed' ? t('common.close') : t('common.cancel')}</Button>
    );

  return (
    <Dialog
      open
      onClose={onClose}
      width={480}
      className="files-share-dialog"
      title={t('drive.shareDialogTitle', { name: file.name })}
      description={t('drive.shareDescriptionWeb')}
      footer={footer}
    >
      {(phase.at === 'checking' || phase.at === 'sharing') && (
        <div className="files-share-status" role="status">
          {phase.at === 'checking' ? t('drive.shareChecking') : t('drive.shareMaking')}
        </div>
      )}
      {phase.at === 'warn' && (
        <div className="files-share-warning" role="alert">
          <div className="files-share-warning-head">
            <WarningFilled aria-hidden="true" /> {t('drive.shareSecretsHeading')}
          </div>
          <div>{t('drive.shareSecretsLead')}</div>
          <ul className="files-share-findings">
            {phase.warnings.map((warning) => (
              <li key={`${warning.kind}-${warning.line}`}>
                <span>{shapeLabel(warning.kind)}</span>
                <span className="files-share-line">{t('drive.shareWarningLine', { line: String(warning.line) })}</span>
              </li>
            ))}
          </ul>
          {phase.partial && <div className="files-share-partial">{partialNote(phase.checkedBytes, t)}</div>}
          <div>{t('drive.shareSecretsRemoveFoot')}</div>
        </div>
      )}
      {phase.at === 'shared' && (
        <div className="files-share-done">
          <div className="files-share-url">
            <Input readOnly value={publicLinkUrl(phase.link.token)} aria-label={t('drive.shareLinkInputAria')} />
            <Button
              onClick={() =>
                void copyText(publicLinkUrl(phase.link.token)).then((copied) =>
                  copied ? toast.success(t('drive.linkCopied')) : toast.error(t('drive.failedCopyLink')),
                )
              }
            >
              {t('drive.copyLink')}
            </Button>
          </div>
          {phase.partial && <div className="files-share-partial">{partialNote(phase.checkedBytes, t)}</div>}
        </div>
      )}
      {phase.at === 'failed' && (
        <div className="files-share-failed" role="alert">
          {t('drive.failedShareFile', { reason: phase.message })}
        </div>
      )}
    </Dialog>
  );
}
