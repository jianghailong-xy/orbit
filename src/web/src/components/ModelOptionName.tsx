import type { ModelOption } from '../lib/workspaceDefaults';

/** A model picker's name for one option. An OpenCode free model also says that it is free and what
 *  happens to what is sent to it. */
export function ModelOptionName({ option }: { option: ModelOption }) {
  if (!option.freePolicy) return <>{option.label}</>;
  return (
    <span className="model-option-free">
      <span className="model-option-free-name">
        {option.label}
        <span className="model-free-tag">Free</span>
      </span>
      <span className="model-free-policy">{option.freePolicy}</span>
    </span>
  );
}
