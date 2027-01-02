import { t as englishT } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { orbitModelPrice } from '../lib/orbitModels';
import type { ModelOption } from '../lib/workspaceDefaults';

/** A model picker's name for one option. An OpenCode free model also says what happens to what is sent to it, in
 *  amber when it may keep or train on code, and the trial's default says it is the recommended one. One of Orbit's own
 *  models says its price. */
export function ModelOptionName({ option }: { option: ModelOption }) {
  const { t } = useLocale();
  const price = option.group === 'orbit' ? orbitModelPrice(option.value, t) : null;
  if (price) {
    return (
      <span className="model-option-free">
        <span className="model-option-free-name">{option.label}</span>
        <span className="model-free-policy">{price}</span>
      </span>
    );
  }
  if (!option.freePolicy && !option.recommended) return <>{option.label}</>;
  return (
    <span className="model-option-free">
      <span className="model-option-free-name">
        {option.label}
        {option.recommended && <span className="model-recommended-tag">{t('sessions.pickerRecommended')}</span>}
      </span>
      {option.freePolicy && (
        <span className={`model-free-policy${option.group === 'unsafe' ? ' is-unsafe' : ''}`}>{option.freePolicy}</span>
      )}
    </span>
  );
}

/** The headings over OpenCode's model groups (board docs/mocks/free-model-trial/03-opencode-picker.png). */
const GROUP_LABEL_KEY = {
  own: 'sessions.pickerGroupOwn',
  orbit: 'sessions.pickerGroupOrbit',
  safe: 'sessions.pickerGroupSafe',
  unsafe: 'sessions.pickerGroupUnsafe',
} as const;
export const OPENCODE_GROUP_LABEL = {
  own: englishT(GROUP_LABEL_KEY.own),
  safe: englishT(GROUP_LABEL_KEY.safe),
  unsafe: englishT(GROUP_LABEL_KEY.unsafe),
} as const;

/** The heading of one OpenCode model group: the safe one with a green check, the other in amber. */
export function ModelGroupLabel({ group }: { group: 'own' | 'orbit' | 'safe' | 'unsafe' }) {
  const { t } = useLocale();
  return (
    <span className={`model-group-label is-${group}`}>
      {(group === 'safe' || group === 'unsafe') && (
        <span className="model-group-icon" aria-hidden="true">
          {group === 'safe' ? '✓' : '!'}
        </span>
      )}
      {t(GROUP_LABEL_KEY[group])}
    </span>
  );
}

/** The free models' menu's way to a model of one's own: the Connect a model chooser (ConnectModelDialog, board
 *  docs/mocks/free-model-trial/04-connect-a-model.png), or, where no chooser is hosted, a new key in a tab of its own. */
export const CONNECT_OWN_MODEL_HREF = '/settings/providers/new';
