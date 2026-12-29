import { useMutation } from '@tanstack/react-query';
import { useRef, type FormEvent, type RefObject } from 'react';
import { api, ApiError } from '../api';
import { useLocale } from '../lib/locale';
import type { SignInMethods } from '../lib/queries';
import { useToast } from '../lib/toast';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Field } from './ui/Field';
import { PasswordInput } from './ui/PasswordInput';
import { useFormFields } from './ui/useFormFields';

/** What a Set password came back from Google with, and the verifier this tab kept for it. */
export interface GoogleConfirmation {
  ticket: string;
  codeVerifier: string;
}

/**
 * Profile → Sign-in methods → Password → Set password, once Google has confirmed the person
 * (docs/google-sign-in-design.md §5.4): the account's first password, twice. The ticket serves one
 * request that reaches it, so a refusal — which says to confirm with Google again — closes the dialog
 * and is said in a toast; any other failure is said inside, and can be tried again.
 */
export function SetPasswordDialog({
  confirmation,
  email,
  onDone,
  onClose,
  returnFocus,
}: {
  confirmation: GoogleConfirmation | null;
  email: string;
  onDone: (signInMethods: SignInMethods) => void;
  onClose: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  const message = useToast();
  const first = useRef<HTMLInputElement>(null);
  const save = useMutation({
    mutationFn: (newPassword: string) =>
      api<{ signInMethods: SignInMethods }>('/auth/google/password/confirm', {
        method: 'POST',
        body: { ...confirmation, newPassword },
      }),
    onSuccess: ({ signInMethods }) => {
      onDone(signInMethods);
      message.success(t('settings.passwordSet'));
      close();
    },
    onError: (e: Error) => {
      if (!(e instanceof ApiError) || e.code === undefined) return;
      message.error(t('settings.passwordSetFailed'), e.message);
      close();
    },
  });
  const close = () => {
    save.reset();
    onClose();
  };

  return (
    <Dialog
      open={confirmation !== null}
      onClose={close}
      title={t('settings.setPassword')}
      width={400}
      initialFocus={first}
      returnFocus={returnFocus}
      busy={save.isPending}
      className="set-password-dialog"
    >
      <SetPasswordForm
        firstRef={first}
        email={email}
        error={save.error}
        pending={save.isPending}
        onCancel={close}
        onSubmit={(newPassword) => save.mutate(newPassword)}
      />
    </Dialog>
  );
}

function SetPasswordForm({
  firstRef,
  email,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  firstRef: RefObject<HTMLInputElement | null>;
  email: string;
  error: Error | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (newPassword: string) => void;
}) {
  const { t } = useLocale();
  const form = useFormFields(
    { newPassword: '', confirmPassword: '' },
    {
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (form.validate()) onSubmit(form.values.newPassword);
  };

  return (
    <form onSubmit={submit}>
      <p style={{ margin: '0 0 16px', color: 'var(--text-2)' }}>{t('settings.setPasswordIntro', { email })}</p>
      {error && (
        <Alert type="error" title={t('settings.passwordSetFailed')} description={error.message} style={{ marginBottom: 16 }} />
      )}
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
            ref={firstRef}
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
      <div className="orbit-overlay-footer">
        <Button disabled={pending} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" type="submit" loading={pending}>
          {t('settings.setPassword')}
        </Button>
      </div>
    </form>
  );
}
