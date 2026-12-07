import type { ModelOption } from '../lib/workspaceDefaults';

/** A model picker's name for one option. An OpenCode free model also says what happens to what is sent to it, in
 *  amber when it may keep or train on code, and the trial's default says it is the recommended one. */
export function ModelOptionName({ option }: { option: ModelOption }) {
  if (!option.freePolicy && !option.recommended) return <>{option.label}</>;
  return (
    <span className="model-option-free">
      <span className="model-option-free-name">
        {option.label}
        {option.recommended && <span className="model-recommended-tag">Recommended</span>}
      </span>
      {option.freePolicy && (
        <span className={`model-free-policy${option.group === 'unsafe' ? ' is-unsafe' : ''}`}>{option.freePolicy}</span>
      )}
    </span>
  );
}

/** The headings over OpenCode's model groups (board docs/mocks/free-model-trial/03-opencode-picker.png). */
export const OPENCODE_GROUP_LABEL = {
  own: 'Your models',
  safe: 'Keeps nothing',
  unsafe: 'May keep or train on your code',
} as const;

/** The heading of one OpenCode model group: the safe one with a green check, the other in amber. */
export function ModelGroupLabel({ group }: { group: 'own' | 'safe' | 'unsafe' }) {
  return (
    <span className={`model-group-label is-${group}`}>
      {group !== 'own' && (
        <span className="model-group-icon" aria-hidden="true">
          {group === 'safe' ? '✓' : '!'}
        </span>
      )}
      {OPENCODE_GROUP_LABEL[group]}
    </span>
  );
}

/** The free models' menu's way to a model of one's own: the Connect a model chooser (ConnectModelDialog, board
 *  docs/mocks/free-model-trial/04-connect-a-model.png), or, where no chooser is hosted, a new key in a tab of its own. */
export const CONNECT_OWN_MODEL_HREF = '/settings/providers/new';
export const CONNECT_OWN_MODEL_LABEL = 'Connect a model for better results →';
export const FREE_MODELS_NOTE = 'Free models · no key needed';
