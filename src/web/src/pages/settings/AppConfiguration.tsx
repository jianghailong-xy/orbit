import { useState, type FormEvent, type ReactNode } from 'react';
import {
  deleteServiceSecret, getService, putServiceSecret, setServiceEnvironment, type ServiceComponentView, type ServiceView,
} from '../../api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { Popconfirm } from '../../components/ui/Popconfirm';
import { Textarea } from '../../components/ui/Textarea';
import { useLocale } from '../../lib/locale';
import { listText } from './appStatus';
import { useAppAction } from './useAppAction';

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

interface GroupProps {
  service: ServiceView;
  component: ServiceComponentView;
  onChanged: () => Promise<void>;
}

/** Each component's environment variables and secrets, and what of them the running app does not have yet. */
export function AppConfiguration({ service, canManage = true, canWork = true, onChanged, onRestart, restarting }: {
  service: ServiceView;
  canManage?: boolean;
  canWork?: boolean;
  onChanged: () => Promise<void>;
  onRestart: () => void;
  restarting: boolean;
}) {
  const { t } = useLocale();
  const pending = service.pendingChanges;
  const changed = [...new Set(pending.map(({ component }) => component))]
    .map((component) => `${component}: ${listText(pending.filter((one) => one.component === component).map(({ name }) => name), t)}`);
  // A secret can wait for a component that a later deploy adds, or outlive one that was removed.
  const others = [...new Set(service.secrets.map(({ component }) => component))]
    .filter((name) => !service.components.some((component) => component.name === name));
  return (
    <section className="app-panel-section" data-section="configuration">
      <div className="app-panel-heading">{t('settings.servicesSectionConfig')}</div>
      {pending.length > 0 && (
        <Alert
          type="warning"
          title={t('settings.servicesPendingTitle')}
          description={t(pending.length === 1 ? 'settings.servicesPendingDescOne' : 'settings.servicesPendingDescMany', { changes: changed.join('. ') })}
          action={<Button size="small" disabled={!canWork} loading={restarting} onClick={onRestart}>{t('settings.servicesRestartApp')}</Button>}
        />
      )}
      {service.state !== 'RUNNING' && <p className="app-panel-muted">{t('settings.servicesChangesApplyNextStart')}</p>}
      {service.components.map((component) => (
        <div key={component.name} className="app-config" data-component={component.name}>
          <div className="app-config-name">{component.name}</div>
          {component.preset ? (
            <p className="app-panel-muted">{t('settings.servicesPresetManagedNote', { component: component.name })}</p>
          ) : (
            <>
              <VariableGroup service={service} component={component} canWrite={canWork} onChanged={onChanged} />
              <SecretGroup service={service} component={component} canWrite={canManage} onChanged={onChanged} />
            </>
          )}
        </div>
      ))}
      {others.map((name) => (
        <div key={name} className="app-config" data-component={name}>
          <div className="app-config-name">{name}</div>
          <p className="app-panel-muted">{t('settings.servicesRemovedComponentSecretsNote', { component: name })}</p>
          <ul className="app-facts">
            {service.secrets.filter(({ component }) => component === name).map((secret) => (
              <SecretRow key={secret.name} service={service} component={name} secret={{ ...secret, required: false }} canWrite={canManage} onChanged={onChanged} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Group({ title, note, adding, canWrite = true, onAdd, addLabel, children }: {
  title: string; note: string; adding: boolean; canWrite?: boolean; onAdd: () => void; addLabel: string; children: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div className="app-config-group" role="group" aria-label={title}>
      <div className="app-panel-heading-row">
        <span className="app-config-title">{title}</span>
        {!adding && canWrite && <Button size="small" onClick={onAdd} aria-label={addLabel}>{t('settings.servicesAdd')}</Button>}
      </div>
      <p className="app-panel-muted">{note}</p>
      {children}
    </div>
  );
}

const Refusal = ({ children }: { children: string | null }) =>
  children ? <div className="app-form-error" role="alert">{children}</div> : null;

function VariableGroup({ service, component, canWrite = true, onChanged }: GroupProps & { canWrite?: boolean }) {
  const { t } = useLocale();
  const [adding, setAdding] = useState(false);
  const entries = Object.entries(component.environment);

  /** The server takes the whole list, so the change is made to the newest one and not to what this page last read. */
  const save = async (change: (environment: Record<string, string>) => void) => {
    const fresh = (await getService(service.id)).components.find(({ name }) => name === component.name);
    const environment = { ...(fresh ?? component).environment };
    change(environment);
    await setServiceEnvironment(service.id, component.name, environment);
    await onChanged();
  };

  return (
    <Group title={t('settings.servicesEnvTitle')} note={t('settings.servicesEnvNote')}
      adding={adding} canWrite={canWrite} onAdd={() => setAdding(true)} addLabel={t('settings.servicesEnvAddAria', { component: component.name })}>
      {entries.length > 0 ? (
        <ul className="app-facts">
          {entries.map(([name, value]) => <VariableRow key={name} component={component.name} name={name} value={value} canWrite={canWrite} save={save} />)}
        </ul>
      ) : !adding && <div className="app-panel-muted">{t('settings.servicesEnvEmpty')}</div>}
      {adding && (
        <VariableForm
          taken={(name) => Object.hasOwn(component.environment, name)
            ? t('settings.servicesEnvAlreadyHas', { component: component.name, name })
            : component.secrets.some((secret) => secret.name === name) ? t('settings.servicesEnvIsSecret', { component: component.name, name }) : null}
          onCancel={() => setAdding(false)}
          onSave={(name, value) => save((environment) => { environment[name] = value; })}
        />
      )}
    </Group>
  );
}

function VariableRow({ component, name, value, canWrite = true, save }: {
  component: string; name: string; value: string; canWrite?: boolean; save: (change: (environment: Record<string, string>) => void) => Promise<void>;
}) {
  const { t } = useLocale();
  const [editing, setEditing] = useState(false);
  const remove = useAppAction();
  if (editing) {
    return (
      <li className="app-fact" data-variable={name}>
        <VariableForm name={name} value={value} onCancel={() => setEditing(false)}
          onSave={(_name, next) => save((environment) => { environment[name] = next; })} />
      </li>
    );
  }
  return (
    <li className="app-fact" data-variable={name}>
      <div className="app-fact-main">
        <code className="service-secret-name">{name}</code>
        <code className="app-value">{value || t('settings.servicesEnvEmptyValue')}</code>
        <Refusal>{remove.error}</Refusal>
      </div>
      {canWrite && (
        <div className="service-secret-actions">
          <Button size="small" onClick={() => setEditing(true)} aria-label={t('settings.servicesEditItemAria', { name })}>{t('common.edit')}</Button>
          <Popconfirm
            title={t('settings.servicesRemoveFromComponentTitle', { name, component })}
            confirmText={t('settings.servicesRemove')}
            danger
            onConfirm={() => remove.run(() => save((environment) => { delete environment[name]; }))}
            trigger={<Button size="small" danger loading={remove.busy} aria-label={t('settings.servicesRemoveItemAria', { name })}>{t('settings.servicesRemove')}</Button>}
          />
        </div>
      )}
    </li>
  );
}

/** Adds a variable, or changes the value of the one it is given. */
function VariableForm({ name: fixed, value: old = '', taken, onSave, onCancel }: {
  name?: string; value?: string; taken?: (name: string) => string | null;
  onSave: (name: string, value: string) => Promise<void>; onCancel: () => void;
}) {
  const { t } = useLocale();
  const [name, setName] = useState(fixed ?? '');
  const [value, setValue] = useState(old);
  const save = useAppAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const wanted = name.trim();
    const refusal = fixed ? null : !VARIABLE_NAME.test(wanted)
      ? t('settings.servicesEnvBadName') : taken?.(wanted) ?? null;
    if (refusal) save.setError(refusal);
    else if (await save.run(() => onSave(wanted, value))) onCancel();
  };
  return (
    <form className="app-form" onSubmit={(event) => void submit(event)}>
      {fixed ? <code className="service-secret-name">{fixed}</code>
        : <Input size="small" placeholder="NAME" aria-label={t('settings.servicesEnvNameAria')} autoFocus value={name} onChange={(e) => setName(e.target.value)} />}
      {/* Several lines, as a one-line field would drop the line breaks of a value that has them. */}
      <Textarea autoSize={{ minRows: 1, maxRows: 8 }} placeholder={t('settings.servicesEnvValuePlaceholder')} aria-label={fixed ? t('settings.servicesEnvValueOfAria', { name: fixed }) : t('settings.servicesEnvValueAria')}
        autoFocus={Boolean(fixed)} value={value} onChange={(e) => setValue(e.target.value)} />
      <Refusal>{save.error}</Refusal>
      <div className="service-secret-actions">
        <Button size="small" variant="primary" type="submit" loading={save.busy}>{fixed ? t('common.save') : t('settings.servicesEnvAddSubmit')}</Button>
        <Button size="small" disabled={save.busy} onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

function SecretGroup({ service, component, canWrite = true, onChanged }: GroupProps & { canWrite?: boolean }) {
  const { t } = useLocale();
  const [adding, setAdding] = useState(false);
  return (
    <Group title={t('settings.servicesSecretsTitle')} note={t('settings.servicesSecretsNote')}
      adding={adding} canWrite={canWrite} onAdd={() => setAdding(true)} addLabel={t('settings.servicesSecretsAddAria', { component: component.name })}>
      {component.setByOrbit.length + component.secrets.length > 0 ? (
        <ul className="app-facts">
          {component.setByOrbit.map((name) => (
            <li key={name} className="app-fact" data-secret={name}>
              <div className="app-secret"><code className="service-secret-name">{name}</code><span className="service-secret-status">{t('settings.servicesSecretManagedByOrbit')}</span></div>
            </li>
          ))}
          {component.secrets.map((secret) => (
            <SecretRow key={secret.name} service={service} component={component.name} secret={secret} canWrite={canWrite} onChanged={onChanged} />
          ))}
        </ul>
      ) : !adding && <div className="app-panel-muted">{t('settings.servicesSecretsEmpty')}</div>}
      {adding && (
        <SecretForm
          taken={(name) => component.setByOrbit.includes(name) ? t('settings.servicesSecretSetByOrbitError', { name })
            : component.secrets.some((secret) => secret.name === name && secret.set) ? t('settings.servicesSecretAlreadyHas', { component: component.name, name })
              : Object.hasOwn(component.environment, name) ? t('settings.servicesSecretIsEnv', { component: component.name, name }) : null}
          onCancel={() => setAdding(false)}
          onSave={async (name, value) => { await putServiceSecret(service.id, component.name, name, value); await onChanged(); }}
        />
      )}
    </Group>
  );
}

function SecretRow({ service, component, secret, canWrite = true, onChanged }: {
  service: ServiceView; component: string; secret: { name: string; required: boolean; set: boolean }; canWrite?: boolean; onChanged: () => Promise<void>;
}) {
  const { t } = useLocale();
  const [replacing, setReplacing] = useState(false);
  const remove = useAppAction();
  const { name, required, set } = secret;
  if (replacing) {
    return (
      <li className="app-fact" data-secret={name}>
        <SecretForm name={name} onCancel={() => setReplacing(false)}
          onSave={async (_name, value) => { await putServiceSecret(service.id, component, name, value); await onChanged(); }} />
      </li>
    );
  }
  return (
    <li className="app-fact" data-secret={name}>
      <div className="app-fact-main">
        <div className="app-secret">
          <code className="service-secret-name">{name}</code>
          <span className="service-secret-status" data-set={set || undefined} data-missing={(required && !set) || undefined}>
            {t(set ? 'settings.servicesSecretSet' : required ? 'settings.servicesSecretMissingRequired' : 'settings.servicesSecretNotSet')}
          </span>
        </div>
        <Refusal>{remove.error}</Refusal>
      </div>
      {canWrite && (
        <div className="service-secret-actions">
          <Button size="small" onClick={() => setReplacing(true)} aria-label={t(set ? 'settings.servicesReplaceItemAria' : 'settings.servicesSetItemAria', { name })}>{t(set ? 'settings.servicesSecretReplace' : 'settings.servicesSecretSetAction')}</Button>
          {set && (
            <Popconfirm
              title={t('settings.servicesRemoveFromComponentTitle', { name, component })}
              description={t(required ? 'settings.servicesSecretRemoveRequiredDesc' : 'settings.servicesSecretRemoveOptionalDesc')}
              confirmText={t('settings.servicesRemove')}
              danger
              onConfirm={() => remove.run(async () => { await deleteServiceSecret(service.id, component, name); await onChanged(); })}
              trigger={<Button size="small" danger loading={remove.busy} aria-label={t('settings.servicesRemoveItemAria', { name })}>{t('settings.servicesRemove')}</Button>}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** Adds a secret, or replaces the one it is given. What was typed is gone with the form. */
function SecretForm({ name: fixed, taken, onSave, onCancel }: {
  name?: string; taken?: (name: string) => string | null; onSave: (name: string, value: string) => Promise<void>; onCancel: () => void;
}) {
  const { t } = useLocale();
  const [name, setName] = useState(fixed ?? '');
  const [value, setValue] = useState('');
  const save = useAppAction();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const wanted = name.trim();
    const refusal = fixed ? null : !SECRET_NAME.test(wanted)
      ? t('settings.servicesSecretBadName') : taken?.(wanted) ?? null;
    if (refusal) save.setError(refusal);
    else if (await save.run(() => onSave(wanted, value))) onCancel();
  };
  return (
    <form className="app-form" autoComplete="off" onSubmit={(event) => void submit(event)}>
      {fixed ? <code className="service-secret-name">{fixed}</code>
        : <Input size="small" placeholder="NAME" aria-label={t('settings.servicesSecretNameAria')} autoFocus value={name} onChange={(e) => setName(e.target.value)} />}
      <PasswordInput size="small" autoComplete="new-password" placeholder={t(fixed ? 'settings.servicesSecretNewValuePlaceholder' : 'settings.servicesEnvValuePlaceholder')} aria-label={fixed ? t('settings.servicesSecretNewValueForAria', { name: fixed }) : t('settings.servicesSecretValueAria')}
        autoFocus={Boolean(fixed)} value={value} onChange={(e) => setValue(e.target.value)} />
      <Refusal>{save.error}</Refusal>
      <div className="service-secret-actions">
        <Button size="small" variant="primary" type="submit" disabled={!value} loading={save.busy}>{fixed ? t('common.save') : t('settings.servicesSecretAddSubmit')}</Button>
        <Button size="small" disabled={save.busy} onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
