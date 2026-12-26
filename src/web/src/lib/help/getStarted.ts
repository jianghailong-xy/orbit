import { englishTranslator, type Translator } from '../locale';
import { ENGINE_CLI_NAME } from '../runnerEngines';

/**
 * The /help home's Get started checklist (docs/mocks/help-center board 01 §3): four steps ticked from what
 * the account really has, not from what the reader clicked.
 */

export interface GetStartedAccount {
  machines: ReadonlyArray<{ name: string; online: boolean; engines?: ReadonlyArray<{ engine: string; auth?: string }> }>;
  /** API keys the account has connected. */
  keys: ReadonlyArray<{ label: string }>;
  /** Account pools. */
  pools: ReadonlyArray<unknown>;
  workspaces: ReadonlyArray<{ name: string }>;
  /** Whether any of the account's tasks is DONE: done work is what Orbit lands on main. */
  hasDoneTask: boolean;
}

export interface GetStartedStep {
  key: 'machine' | 'model' | 'workspace' | 'task';
  title: string;
  done: boolean;
  /** What it says under the title: what was found when done, what to do when not. */
  detail: string;
  /** Where Start goes. */
  to: string;
}

export function getStartedSteps(account: GetStartedAccount, t: Translator['t'] = englishTranslator.t): GetStartedStep[] {
  const online = account.machines.find((m) => m.online);
  let signedIn: string | null = null;
  for (const machine of account.machines) {
    const engine = machine.engines?.find((e) => e.auth === 'yes');
    if (engine) {
      const engineName = ENGINE_CLI_NAME[engine.engine as keyof typeof ENGINE_CLI_NAME] ?? engine.engine;
      signedIn = t('common.helpStepModelSignedIn', { engine: engineName });
      break;
    }
  }
  const model = signedIn ?? account.keys[0]?.label ?? (account.pools.length > 0 ? t('common.helpStepModelAccountPool') : null);
  const workspace = account.workspaces[0];
  return [
    {
      key: 'machine',
      title: t('common.helpStepMachineTitle'),
      done: !!online,
      detail: online ? t('common.helpStepMachineDone', { name: online.name }) : t('common.helpStepMachineTodo'),
      to: '/settings/machines/new',
    },
    {
      key: 'model',
      title: t('common.helpStepModelTitle'),
      done: model !== null,
      detail: model ?? t('common.helpStepModelTodo'),
      to: '/settings/providers/new',
    },
    {
      key: 'workspace',
      title: t('common.helpStepWorkspaceTitle'),
      done: !!workspace,
      detail: workspace ? workspace.name : t('common.helpStepWorkspaceTodo'),
      to: '/settings/workspaces/new',
    },
    {
      key: 'task',
      title: t('common.helpStepTaskTitle'),
      done: account.hasDoneTask,
      detail: account.hasDoneTask ? t('common.helpStepTaskDone') : t('common.helpStepTaskTodo'),
      to: '/help/get-started/your-first-task',
    },
  ];
}
