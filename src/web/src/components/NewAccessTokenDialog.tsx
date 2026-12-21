import { useRef, useState, type RefObject } from 'react';
import type { AccessTokenLifetime } from '../api';
import {
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  FILES_SCOPE,
  NOTIFY_SCOPE,
  SCOPE_GROUPS,
  SCOPE_PRESETS,
  type ScopePreset,
  fullDate,
  scopesOfPreset,
} from '../lib/accessTokens';
import { useLocale } from '../lib/locale';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { MultiSelect } from './ui/MultiSelect';
import { Radio, RadioGroup } from './ui/Radio';

const DAY_MS = 86_400_000;

/** What the dialog asks the server to issue. */
export interface NewAccessToken {
  name: string;
  scopes: string[];
  workspaceIds: string[];
  expiresInDays: AccessTokenLifetime;
}

/**
 * Settings → Access tokens → New token (docs/personal-access-token-design.md §9): a name; what the
 * token can do — read-only, read & write, or a pick resource by resource; which workspaces it is
 * confined to, if any; and how long it lives — 30, 90 or 365 days, or never, 90 unless another is
 * chosen. Choosing never says what it risks right there. The form starts over each time it opens.
 */
export function NewAccessTokenDialog({
  open,
  onClose,
  onCreate,
  creating,
  workspaces,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (token: NewAccessToken) => void;
  creating: boolean;
  workspaces: readonly { id: string; name: string }[];
}) {
  const { t } = useLocale();
  // The name is where typing starts.
  const name = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={open} onClose={onClose} title={t('settings.accessTokensDialogTitle')} width={560} initialFocus={name} className="access-token-dialog">
      <NewTokenForm nameRef={name} onClose={onClose} onCreate={onCreate} creating={creating} workspaces={workspaces} />
    </Dialog>
  );
}

function NewTokenForm({
  nameRef,
  onClose,
  onCreate,
  creating,
  workspaces,
}: {
  nameRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onCreate: (token: NewAccessToken) => void;
  creating: boolean;
  workspaces: readonly { id: string; name: string }[];
}) {
  const { t, resolved: locale } = useLocale();
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<ScopePreset>('read');
  const [picked, setPicked] = useState<string[]>([]);
  const [workspaceIds, setWorkspaceIds] = useState<string[]>([]);
  const [expiry, setExpiry] = useState(DEFAULT_EXPIRY);
  const scopes = preset === 'custom' ? picked : scopesOfPreset(preset);
  const lifetime = EXPIRY_OPTIONS.find((option) => option.value === expiry)!.days;
  const canCreate = name.trim() !== '' && scopes.length > 0;

  const choosePreset = (next: ScopePreset) => {
    // Custom starts from what the preset it leaves granted.
    if (next === 'custom') setPicked(scopes);
    setPreset(next);
  };
  // Writing a resource needs reading it to be of use, so the two move together: write brings read
  // along, and giving up read gives up write.
  const toggle = (scope: string, on: boolean) => {
    if (scope === FILES_SCOPE || scope === NOTIFY_SCOPE) {
      setPicked((current) => (on ? [...new Set([...current, scope])] : current.filter((s) => s !== scope)));
      return;
    }
    const group = SCOPE_GROUPS.find((g) => g.read === scope || g.write === scope)!;
    setPicked((current) => {
      if (on) return [...new Set([...current, scope, group.read])];
      return current.filter((s) => s !== scope && !(scope === group.read && s === group.write));
    });
  };
  const create = () =>
    canCreate && onCreate({ name: name.trim(), scopes, workspaceIds, expiresInDays: lifetime });

  return (
    <div className="access-token-form">
      <label className="access-token-field">
        <span className="access-token-label">{t('settings.accessTokensColName')}</span>
        <Input
          ref={nameRef}
          value={name}
          maxLength={100}
          placeholder={t('settings.accessTokensNamePlaceholder')}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.repeat && !event.nativeEvent.isComposing) create();
          }}
        />
      </label>

      <div className="access-token-field">
        <span className="access-token-label" id="access-token-access">
          {t('settings.accessTokensColAccess')}
        </span>
        <RadioGroup<ScopePreset> aria-labelledby="access-token-access" variant="button" value={preset} onValueChange={choosePreset}>
          {SCOPE_PRESETS.map((option) => (
            <Radio key={option.value} value={option.value}>
              {t(option.labelKey)}
            </Radio>
          ))}
        </RadioGroup>
        {preset === 'custom' ? (
          <div className="access-token-scopes" role="group" aria-label={t('settings.accessTokensScopesLabel')}>
            {SCOPE_GROUPS.map((group) => (
              <div key={group.resource} className="access-token-scope-row">
                <span>{t(group.resourceKey)}</span>
                <Checkbox checked={picked.includes(group.read)} onCheckedChange={(on) => toggle(group.read, on)}>
                  {t('settings.accessTokensPermRead')}
                </Checkbox>
                {group.write ? (
                  <Checkbox checked={picked.includes(group.write)} onCheckedChange={(on) => toggle(group.write!, on)}>
                    {t('settings.accessTokensPermWrite')}
                  </Checkbox>
                ) : (
                  <span />
                )}
              </div>
            ))}
            <div className="access-token-scope-row">
              <span>{t('settings.accessTokensResourceDrive')}</span>
              <Checkbox checked={picked.includes(FILES_SCOPE)} onCheckedChange={(on) => toggle(FILES_SCOPE, on)}>
                {t('settings.accessTokensPresetReadWrite')}
              </Checkbox>
              <span />
            </div>
            <div className="access-token-scope-row">
              <span>{t('settings.accessTokensResourceNotifications')}</span>
              <Checkbox checked={picked.includes(NOTIFY_SCOPE)} onCheckedChange={(on) => toggle(NOTIFY_SCOPE, on)}>
                {t('settings.accessTokensPermSend')}
              </Checkbox>
              <span />
            </div>
          </div>
        ) : (
          <div className="access-token-help">
            {preset === 'read' ? t('settings.accessTokensReadHelp') : t('settings.accessTokensReadWriteHelp')}
          </div>
        )}
        <div className="access-token-help">{t('settings.accessTokensNoApprovalHelp')}</div>
      </div>

      <div className="access-token-field">
        <span className="access-token-label" id="access-token-workspaces">
          {t('settings.accessTokensColWorkspaces')}
        </span>
        <MultiSelect
          aria-labelledby="access-token-workspaces"
          clearable
          placeholder={t('settings.accessTokensAllWorkspaces')}
          value={workspaceIds}
          onValueChange={setWorkspaceIds}
          options={workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
        />
        <div className="access-token-help">{t('settings.accessTokensWorkspacesHelp')}</div>
      </div>

      <div className="access-token-field">
        <span className="access-token-label" id="access-token-expiry">
          {t('settings.accessTokensColExpires')}
        </span>
        <RadioGroup<string> aria-labelledby="access-token-expiry" variant="button" value={expiry} onValueChange={setExpiry}>
          {EXPIRY_OPTIONS.map((option) => (
            <Radio key={option.value} value={option.value}>
              {t(option.labelKey)}
            </Radio>
          ))}
        </RadioGroup>
        {lifetime === null ? (
          <Alert type="warning" className="access-token-never-warning" title={t('settings.accessTokensNeverWarning')} />
        ) : (
          <div className="access-token-help">
            {t('settings.accessTokensStopsWorkingOn', {
              date: fullDate(new Date(Date.now() + lifetime * DAY_MS).toISOString(), locale),
            })}
          </div>
        )}
      </div>

      <div className="access-token-actions">
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!canCreate} loading={creating} onClick={create}>
          {t('settings.accessTokensCreateButton')}
        </Button>
      </div>
    </div>
  );
}
