import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { api } from '../api';
import { englishTranslator, useLocale } from '../lib/locale';
import { accessTokensQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Dialog } from './ui/Dialog';
import { Field } from './ui/Field';
import { PasswordInput } from './ui/PasswordInput';
import { useFormFields } from './ui/useFormFields';

export const CHANGE_PASSWORD = englishTranslator.t('settings.changePassword');
export const NEW_PASSWORD_RULE = englishTranslator.t('settings.passwordRule');

interface PwdValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  /** Also revoke every personal access token; unticked, they keep working (§11.3). */
  revokeAccessTokens?: boolean;
}

const NO_PASSWORDS = { currentPassword: '', newPassword: '', confirmPassword: '' };

/**
 * Profile → Sign-in methods → Password → Change (docs/mocks/profile-change-password-dialog): the
 * current password, the new one twice, and whether to revoke every access token as well. The password
 * is re-verified server-side; the session keeps working, and so do access tokens unless the box is
 * ticked. The form starts over each time the dialog opens. A refusal is said inside the dialog, which
 * stays open with what was typed; while the request is out the dialog cannot be closed. Done, it closes
 * and a toast says so.
 */
export function ChangePasswordDialog({
  open,
  onClose,
  returnFocus,
}: {
  open: boolean;
  onClose: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const current = useRef<HTMLInputElement>(null);
  const change = useMutation({
    mutationFn: (v: PwdValues) =>
      api<{ success: boolean; revokedAccessTokens?: number }>('/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: v.currentPassword,
          newPassword: v.newPassword,
          ...(v.revokeAccessTokens ? { revokeAccessTokens: true } : {}),
        },
      }),
    onSuccess: (result) => {
      const revoked = result?.revokedAccessTokens ?? 0;
      if (revoked > 0) {
        void qc.invalidateQueries({ queryKey: accessTokensQuery().queryKey });
        message.success(t('settings.passwordChanged'), t('settings.tokensRevokedCount', { count: revoked }));
      } else {
        message.success(t('settings.passwordChanged'));
      }
      close();
    },
    onError: () => current.current?.focus(),
  });
  const close = () => {
    change.reset();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('settings.changePassword')}
      width={400}
      initialFocus={current}
      returnFocus={returnFocus}
      busy={change.isPending}
      className="change-password-dialog"
    >
      <ChangePasswordForm
        currentRef={current}
        error={change.error}
        pending={change.isPending}
        onCancel={close}
        onSubmit={(values) => change.mutate(values)}
      />
    </Dialog>
  );
}

function ChangePasswordForm({
  currentRef,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  currentRef: RefObject<HTMLInputElement | null>;
  error: Error | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (values: PwdValues) => void;
}) {
  const { t } = useLocale();
  const form = useFormFields(
    NO_PASSWORDS,
    {
      currentPassword: [(value) => (value ? null : t('settings.enterCurrentPassword'))],
      newPassword: [
        (value) => (value ? null : t('settings.enterNewPassword')),
        (value) => (!value || [...value].length >= 6 ? null : t('settings.passwordRule')),
      ],
      confirmPassword: [
        (value) => (value ? null : t('settings.confirmNewPasswordRequired')),
        (value, values) => (!value || values.newPassword === value ? null : t('settings.passwordsDoNotMatch')),
      ],
    },
    { confirmPassword: ['newPassword'] },
  );
  const [revokeTokens, setRevokeTokens] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (form.validate()) onSubmit({ ...form.values, revokeAccessTokens: revokeTokens });
  };

  return (
    <form onSubmit={submit}>
      {error && (
        <Alert type="error" title={t('settings.passwordChangeFailed')} description={error.message} style={{ marginBottom: 16 }} />
      )}
      <Field id="currentPassword" label={t('settings.currentPassword')} required errors={form.errors.currentPassword}>
        {(control) => (
          <PasswordInput
            {...control}
            ref={currentRef}
            autoComplete="current-password"
            invalid={!!form.errors.currentPassword?.length}
            value={form.values.currentPassword}
            onChange={(e) => form.set('currentPassword', e.target.value)}
          />
        )}
      </Field>
      <Field
        id="newPassword"
        label={t('settings.newPassword')}
        required
        errors={form.errors.newPassword}
        extra={form.errors.newPassword?.length ? undefined : t('settings.passwordRule')}
      >
        {(control) => (
          <PasswordInput
            {...control}
            autoComplete="new-password"
            invalid={!!form.errors.newPassword?.length}
            value={form.values.newPassword}
            onChange={(e) => form.set('newPassword', e.target.value)}
          />
        )}
      </Field>
      <Field id="confirmPassword" label={t('settings.confirmNewPassword')} required errors={form.errors.confirmPassword}>
        {(control) => (
          <PasswordInput
            {...control}
            autoComplete="new-password"
            invalid={!!form.errors.confirmPassword?.length}
            value={form.values.confirmPassword}
            onChange={(e) => form.set('confirmPassword', e.target.value)}
          />
        )}
      </Field>
      <Field
        id="revokeAccessTokens"
        extra={t('settings.revokeAllTokensHint')}
      >
        {(control) => (
          <Checkbox {...control} checked={revokeTokens} onCheckedChange={setRevokeTokens}>
            {t('settings.revokeAllTokens')}
          </Checkbox>
        )}
      </Field>
      <div className="orbit-overlay-footer">
        <Button disabled={pending} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" type="submit" loading={pending}>
          {t('settings.changePassword')}
        </Button>
      </div>
    </form>
  );
}
