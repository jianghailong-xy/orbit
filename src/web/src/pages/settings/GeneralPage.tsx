import { TRANSLATION_LANGUAGE_NAMES, TRANSLATION_LANGUAGES, type TranslationLanguage } from '@orbit/shared';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { NumberInput } from '../../components/ui/NumberInput';
import { Select } from '../../components/ui/Select';
import { Switch } from '../../components/ui/Switch';
import { renderSegments, useLocale } from '../../lib/locale';
import { agentLanguageOf, translationLanguageOf } from '../../lib/translation';
import { DEFAULT_PERMISSION_MODE, MODE_OPTIONS } from '../../lib/workspaceDefaults';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';

/*
 * Each row's hint is the one line the board (docs/mocks/settings-redesign, board-2) shortens it to, kept
 * in the Settings index with the row's title; the full text it had before is the control's tooltip.
 */
export const GENERAL_HINTS = {
  defaultPermissionMode: {
    short: S.defaultPermissionMode.description,
    full: 'The mode a new session starts in, unless the composer picks another. Account-wide: the mode is a property of the run, not of the workspace it runs in.',
  },
  promptSuggestions: {
    short: S.promptSuggestions.description,
    full: "When a Claude turn ends, the empty message box offers what you'd probably type next. Each suggestion is one more request on that session's Claude account.",
  },
  recaps: {
    short: S.recaps.description,
    full: 'Session lists show the one-line summary the server writes for each conversation, in place of its raw last reply, and the conversation ends with it. Off: the raw last reply, and no summary in the conversation.',
  },
  enableOrchestration: {
    short: S.enableOrchestration.description,
    full: 'Sessions in every workspace can start and manage other sessions, and manage your agents and runners, through the orbit MCP tools and CLI: create, change and delete agents, install engines on runners and delete them. Off → those tools are hidden and refused.',
  },
  cardFreeTaskCreates: {
    short: S.cardFreeTaskCreates.description,
    full: "A session's first tasks are created without a confirmation card; the one after, and every one after that, waits for you. Every task the session created counts, including ones you approved. A session in a narrower mode than your default always asks. 8 unless you set another number, up to 50.",
  },
} as const;

const TRANSLATION_LANGUAGE_OPTIONS = TRANSLATION_LANGUAGES.map((value) => ({
  value,
  label: TRANSLATION_LANGUAGE_NAMES[value],
}));

/**
 * Settings → General (board-2): how new sessions start, then whether sessions may orchestrate others.
 * The permission default is what a new session starts in when the composer names no mode (it used to live
 * per workspace — see common/permission-mode.ts for why the posture belongs to the run). Every row saves
 * the moment it changes.
 */
export function GeneralSettingsPage() {
  const { t, segments } = useLocale();
  const { me, prefs, save } = usePreferences();
  // A server without a DeepSeek key cannot translate: Translation is drawn disabled with frame 2's
  // notice, whatever the preference says.
  const translationUnavailable = me !== undefined && me.translationAvailable !== true;
  // The same for the prompt optimizer (board docs/mocks/prompt-optimizer, frame 1b).
  const optimizerUnavailable = me !== undefined && me.promptOptimizerAvailable !== true;
  return (
    <div className="settings-page">
      <SettingsHeader title={t('settings.pageGeneral')} description={t('settings.subtitleGeneral')} />

      <SettingsSection title={t('settings.sectionNewSessions')}>
        <SettingsCard>
          <SettingsRow
            anchor={S.defaultPermissionMode.anchor}
            title={t('settings.defaultPermissionMode')}
            description={t('settings.defaultPermissionModeShort')}
            tooltip={t('settings.defaultPermissionModeFull')}
            control={
              <Select
                aria-label={t('settings.defaultPermissionMode')}
                style={{ width: 200 }}
                value={prefs.defaultPermissionMode ?? DEFAULT_PERMISSION_MODE}
                options={MODE_OPTIONS}
                onValueChange={(v) => v !== null && save.mutate({ defaultPermissionMode: v })}
                loading={save.isPending}
              />
            }
          />
          {/* Absent means on, like the switches below. The engine reads it when it starts, so a
              session already running keeps what it started with. */}
          <SettingsRow
            anchor={S.promptSuggestions.anchor}
            title={t('settings.suggestedReplies')}
            description={t('settings.suggestedRepliesShort')}
            tooltip={t('settings.suggestedRepliesFull')}
            control={
              <Switch
                aria-label={t('settings.suggestedReplies')}
                checked={prefs.promptSuggestions ?? true}
                onCheckedChange={(v) => save.mutate({ promptSuggestions: v })}
                loading={save.isPending}
              />
            }
          />
          {/* Absent means ON; only an explicit false turns it off (owner's decision of 2026-11-16). Without the server's
              DeepSeek key it is drawn disabled with frame 1b's notice, whatever the preference says. */}
          <SettingsRow
            anchor={S.promptOptimizer.anchor}
            title={t('settings.promptOptimizer')}
            description={t('settings.promptOptimizerDescription')}
            control={
              <Switch
                aria-label={t('settings.promptOptimizer')}
                checked={!optimizerUnavailable && prefs.promptOptimizer !== false}
                disabled={optimizerUnavailable}
                onCheckedChange={(v) => save.mutate({ promptOptimizer: v })}
                loading={save.isPending}
              />
            }
          />
          {optimizerUnavailable && (
            <div className="settings-translation-notice" role="note">
              {renderSegments(segments('settings.promptOptimizerUnavailable'), { 0: (c) => <code>{c}</code> })}
            </div>
          )}
          {/* Absent means on, like the switch above. Read by every client's session list, so turning
              it off holds on the phone and the Mac too — it is one account-wide answer. */}
          <SettingsRow
            anchor={S.recaps.anchor}
            title={t('settings.sessionRecaps')}
            description={t('settings.sessionRecapsShort')}
            tooltip={t('settings.sessionRecapsFull')}
            control={
              <Switch
                aria-label={t('settings.sessionRecaps')}
                checked={prefs.recaps ?? true}
                onCheckedChange={(v) => save.mutate({ recaps: v })}
                loading={save.isPending}
              />
            }
          />
        </SettingsCard>
      </SettingsSection>

      {/* Settings › Translation (docs/mocks/session-translation, frames 1 and 2): one account-wide switch,
          absent = off, the language the owner writes and reads in, and the language agents work in (absent =
          English). Both pickers offer the one shared list. */}
      <SettingsSection title={t('settings.sectionTranslation')}>
        <SettingsCard>
          <SettingsRow
            anchor={S.translationEnabled.anchor}
            title={t('settings.translateConversations')}
            description={t('settings.translateConversationsDescription', {
              language: TRANSLATION_LANGUAGE_NAMES[agentLanguageOf(me)],
            })}
            control={
              <Switch
                aria-label={t('settings.translateConversations')}
                checked={!translationUnavailable && prefs.translationEnabled === true}
                disabled={translationUnavailable}
                onCheckedChange={(v) => save.mutate({ translationEnabled: v })}
                loading={save.isPending}
              />
            }
          />
          {translationUnavailable && (
            <div className="settings-translation-notice" role="note">
              {renderSegments(segments('settings.translationUnavailable'), { 0: (c) => <code>{c}</code> })}
            </div>
          )}
          <SettingsRow
            anchor={S.translationLanguage.anchor}
            title={t('settings.yourLanguage')}
            description={t('settings.yourLanguageDescription')}
            control={
              <Select<TranslationLanguage>
                aria-label={t('settings.yourLanguage')}
                style={{ width: 200 }}
                value={translationLanguageOf(me)}
                options={TRANSLATION_LANGUAGE_OPTIONS}
                disabled={translationUnavailable}
                onValueChange={(v) => v !== null && save.mutate({ translationLanguage: v })}
                loading={save.isPending}
              />
            }
          />
          <SettingsRow
            anchor={S.agentLanguage.anchor}
            title={t('settings.agentsWorkIn')}
            description={t('settings.agentsWorkInDescription')}
            control={
              <Select<TranslationLanguage>
                aria-label={t('settings.agentsWorkIn')}
                style={{ width: 200 }}
                value={agentLanguageOf(me)}
                options={TRANSLATION_LANGUAGE_OPTIONS}
                disabled={translationUnavailable}
                onValueChange={(v) => v !== null && save.mutate({ translationAgentLanguage: v })}
                loading={save.isPending}
              />
            }
          />
          {/* "Show both languages" (docs/mocks/session-translation/02-bilingual.png, mark A): only while
              translation is on; absent = off. */}
          {!translationUnavailable && prefs.translationEnabled === true && (
            <SettingsRow
              anchor={S.translationBilingual.anchor}
              title={t('settings.showBothLanguages')}
              control={
                <Switch
                  aria-label={t('settings.showBothLanguages')}
                  checked={prefs.translationBilingual === true}
                  onCheckedChange={(v) => save.mutate({ translationBilingual: v })}
                  loading={save.isPending}
                />
              }
            />
          )}
        </SettingsCard>
        <p className="settings-translation-footnote">
          {t('settings.translationBilingualFootnote')} {t('settings.translationFootnote')}
        </p>
      </SettingsSection>

      {/* One switch for the whole account, not one per workspace: the server reads it live on
          every claim, spawn and call, so turning it off takes the tools away everywhere at once.
          Absent means on — only turning it off is ever written. */}
      <SettingsSection title={t('settings.sectionOrchestration')}>
        <SettingsCard>
          <SettingsRow
            anchor={S.enableOrchestration.anchor}
            title={t('settings.letSessionsOrchestrate')}
            description={t('settings.letSessionsOrchestrateShort')}
            tooltip={t('settings.letSessionsOrchestrateFull')}
            control={
              <Switch
                aria-label={t('settings.letSessionsOrchestrate')}
                checked={prefs.enableOrchestration ?? true}
                onCheckedChange={(v) => save.mutate({ enableOrchestration: v })}
                loading={save.isPending}
              />
            }
          />
          {/* docs/mocks/card-free-task-creates: absent reads as the server's default, 8; 0 cards every create. */}
          <SettingsRow
            anchor={S.cardFreeTaskCreates.anchor}
            title={t('settings.cardFreeTaskCreates')}
            description={t('settings.cardFreeTaskCreatesShort')}
            tooltip={t('settings.cardFreeTaskCreatesFull')}
            control={
              <NumberInput
                aria-label={t('settings.cardFreeTaskCreates')}
                style={{ width: 96 }}
                value={prefs.cardFreeTaskCreates ?? 8}
                min={0}
                max={50}
                step={1}
                precision={0}
                onValueChange={(v) => v !== null && v !== (prefs.cardFreeTaskCreates ?? 8) && save.mutate({ cardFreeTaskCreates: v })}
              />
            }
          />
        </SettingsCard>
      </SettingsSection>

      {/* docs/runner-beta-updates-design.md: absent means off; only `true` turns betas on. */}
      <SettingsSection title={t('settings.updates')}>
        <SettingsCard>
          <SettingsRow
            anchor={S.acceptBetaUpdates.anchor}
            title={t('settings.betaUpdates')}
            description={t('settings.betaUpdatesDescription')}
            control={
              <Switch
                aria-label={t('settings.betaUpdates')}
                checked={prefs.acceptBetaUpdates === true}
                onCheckedChange={(v) => save.mutate({ acceptBetaUpdates: v })}
                loading={save.isPending}
              />
            }
          />
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
