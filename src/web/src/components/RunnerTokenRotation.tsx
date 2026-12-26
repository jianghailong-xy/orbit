import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../api';
import { copyText } from '../lib/clipboard';
import { useToast } from '../lib/toast';
import type { Runner } from './TasksSidePanel';
import { Button } from './ui/Button';
import { useConfirm } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { useMachineName } from '../lib/managedRunner';
import { renderSegments, useLocale } from '../lib/locale';

/**
 * Rotating a runner's token: the confirmation that says what it breaks, then the new token, shown
 * exactly once. A machine card's ⋯ menu on Infrastructure and the runner's own Actions menu both
 * offer it, so both mount this rather than each keeping a copy of the words. `dialogs` is where both
 * are drawn.
 */
export function useRunnerTokenRotation() {
  const { t, segments } = useLocale();
  const message = useToast();
  const machineNameOf = useMachineName();
  const [confirm, confirmation] = useConfirm();
  // The freshly minted token from a rotation, shown exactly once.
  const [revealed, setRevealed] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  // The "Copied" reset is cancelled when this goes, so it never updates a component that is gone.
  const copiedReset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedReset.current), []);
  // Where focus goes once the token is put away: the menu's button the rotation was asked from.
  const [returnFocus, setReturnFocus] = useState<RefObject<HTMLElement | null> | undefined>();

  const rotateMut = useMutation({
    mutationFn: ({ id }: { id: string; name: string }) =>
      api<{ token: string }>(`/runners/${id}/rotate-token`, { method: 'POST' }),
    onSuccess: (data, vars) => {
      setCopied(false);
      setRevealed({ name: vars.name, token: data.token });
    },
    onError: (e: Error) => message.error(t('projects.runnerTokenRotateFailed'), e.message),
  });

  /** Asked from a menu: `from` is the button that opened it, where focus returns. */
  const confirmRotate = (r: Runner, from?: RefObject<HTMLElement | null>) => {
    setReturnFocus(from);
    void confirm({
      title: t('projects.runnerTokenRotateTitle', { machine: machineNameOf(r) }),
      description: t('projects.runnerTokenRotateBody'),
      confirmText: t('projects.runnerTokenRotate'),
      cancelText: t('common.cancel'),
      onConfirm: () => rotateMut.mutateAsync({ id: r.id, name: machineNameOf(r) }),
      returnFocus: from,
    });
  };

  const copyToken = () => {
    if (!revealed) return;
    void copyText(revealed.token).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(copiedReset.current);
      copiedReset.current = setTimeout(() => setCopied(false), 1600);
    });
  };

  const dialogs = (
    <>
      {confirmation}
      <Dialog
        className="runner-dialog"
        title={t('projects.runnerTokenNew')}
        open={revealed !== null}
        onClose={() => setRevealed(null)}
        returnFocus={returnFocus}
        footer={
          <Button variant="primary" onClick={() => setRevealed(null)}>
            {t('common.done')}
          </Button>
        }
      >
        <div style={{ color: 'var(--text-3)', fontSize: 13, marginBottom: 12 }}>
          {renderSegments(segments('projects.runnerTokenCopyNow', { machine: revealed?.name ?? '' }), {
            0: (children) => <code>{children}</code>,
            1: (children) => <code>{children}</code>,
            2: (children) => <b>{children}</b>,
          })}
        </div>
        <div className="runner-token-box">{revealed?.token}</div>
        <Button icon={copied ? <CheckOutlined /> : <CopyOutlined />} onClick={copyToken} style={{ marginTop: 12 }}>
          {copied ? t('settings.accountCopyCopied') : t('projects.runnerTokenCopy')}
        </Button>
      </Dialog>
    </>
  );

  return { confirmRotate, dialogs };
}
