export * from './enums';
export * from './events';
export * from './background';
export * from './shareRedaction';
export * from './backgroundRow';
export * from './dto';
export * from './engineUpdateReport';
export * from './permissionSemantics';
export * from './bashRules';
export * from './claude-region-check';
export * from './claude-regions';
export * from './codec';
export * from './codexRateLimitReset';
export * from './criteria-changes';
export * from './dbConflict';
export * from './evidence-gaps';
export * from './link-preview';
export * from './managedRunner';
export * from './managedRunnerDisplay';
export * from './realtime';
export * from './models';
export * from './cursorModels';
export * from './mergeRecovery';
export * from './owner-confirmation';
export * from './owner-confirmation-review';
export * from './planUsage';
export * from './project-progress';
export * from './projects-brief';
export * from './project-done';
export * from './project-start';
export * from './coordinator-handoff';
export * from './project-ruling';
export * from './providerPresets';
export * from './openCodeKeys';
export * from './piKeys';
export * from './openCodeFreeModels';
export * from './orbitModels';
export * from './providerEngines';
export * from './providerTransport';
export * from './retry';
export * from './runFailureKind';
export * from './recovery';
export * from './searchTerms';
export * from './sessionCreatedTasks';
export * from './questionRecord';
export * from './ownerChatReply';
export * from './toolReceiptError';
export * from './toolReceiptLinks';
export * from './session-message';
export * from './session-guests';
export * from './session-phase';
export * from './sessionFailureReason';
export * from './sessionFailureCopy';
export * from './session-request';
export * from './source';
export * from './source-refusal';
export * from './task-start';
export * from './scheduled-run-card';
export * from './task-run-reason';
export * from './watch';
export * from './wiki';
export * from './wikiArticles';
export * from './wikiHealth';
export * from './wikiMaintain';
export * from './wikiPlan';
export * from './wikiDocs';
export * from './wikiJobs';
export * from './wikiRepoOps';
export * from './wikiSystemModel';
export * from './wikiChat';
export * from './driveChat';
export * from './session-chat';
export * from './driveActivity';
export * from './dingtalk';
export * from './feishu';
export * from './github';
export * from './pull-request-landing';
export * from './landing-hold';
export * from './translation';
export * from './help';
export * from './clients';
export * from './prompt-optimizer';
export * from './beta-updates';
export * from './agyHookTrust';

/** Hard cap on a single user prompt / turn message, in characters. An oversized input
 *  freezes the web and macOS clients — one giant text node lays out synchronously on the
 *  main thread — so the composer blocks it client-side and the server rejects it (400) as a
 *  backstop. Very large content belongs in an uploaded file the agent reads, not a prompt. */
export const MAX_PROMPT_CHARS = 50_000;

/** How long a soft-deleted session stays recoverable in Trash before the server
 *  permanently purges it (and all its data, via ON DELETE CASCADE). The web shows a
 *  countdown from `deletedAt`; the apiserver reaper enforces the same window. Shared so
 *  the two never disagree. */
export const TRASH_RETENTION_DAYS = 30;
export * from './taskProgress';
export * from './taskProgressCopy';
export * from './push';
export * from './orbit-turn-cards';
export * from './mainCheckoutGit';
export * from './schedule';
export * from './condition';
export * from './settingsIndex';
export * from './settingsTiers';
export * from './ownerRequestChange';
export * from './ownerRequestDisplayTitle';
export * from './ownerRequestProjectReopen';
export * from './ownerRequestLandingPolicy';
export * from './ownerRequestGitIdentity';
export * from './taskStatusReason';

// The Chinese catalog is available only via @orbit/shared/i18n/zh-Hans.
export * from './i18n/locales.js';
export * from './i18n/localeFormat.js';
export * from './i18n/generated/keys.js';
export { messages as englishMessages, t, segments } from './i18n/generated/en.js';
export type { Segment } from './i18n/format.js';
export * from './imageSizes';
export * from './timelineMarkers';
export * from './priceList';
export * from './accountBilling';
export * from './queued-merge';
export * from './noLoginHere';
