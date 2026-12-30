# Language switching

Add instant, account-synced UI and server-generated copy language switching across Web, macOS, iOS, Android, and API server, starting with English (`en`, canonical source) and Simplified Chinese (`zh-Hans`), configured separately from Session Translation ("Your language"). Includes all signed-in surfaces, `/admin/*`, signed-out app-adjacent routes (`/login`, `/enroll`, `/setup`, `/cli-login`, `/delete-account`, `/delete-data`, `/s/:token`, `/help` chrome), emails, push notifications, Feishu cards/replies, and human-edge API errors. Excludes public marketing/SEO pages (`/`, `/download`, `/privacy`) and all agent-facing text (`/api/runner/*`, MCP receipts, coordinator/wiki prompts, runner logs, stored DB error/title columns).

## Locked product decisions
- Initial locales: `en` (canonical source) and `zh-Hans`.
- `zh-TW` / `zh-HK` / `zh-Hant` OS locales fall back to `en` under `uiLanguage: 'system'` in v1.
- Expose `Settings -> Appearance -> Language` early (Phase 1 / first Appearance pass) for dogfooding.
- Include `/admin/*` and `/s/:token` in v1; leave public marketing/SEO pages (`/`, `/download`, `/privacy`, `entry-home-ssr.tsx`, `scripts/prerender-home.mjs`) English-only for now.
- Standardize Simplified Chinese native label as `简体中文` across both Settings (`UI_LANGUAGES`) and Help Center (`HELP_LANGUAGES`).
- Keep `uiLanguage` completely independent from Session Translation (`translationLanguage` / `translationAgentLanguage`).

## Architectural invariants
1. Single source of truth & namespace-sharded codegen:
   - Store canonical English and translated catalogs in `src/shared/locales/{en,zh-Hans}/{common,settings,auth,sessions,projects,wiki,drive,admin,server}.json`.
   - `scripts/gen-i18n.mjs` emits typed TS (`src/shared/src/i18n/generated/`), namespace-sharded pure-Swift `OrbitL10n` (`OrbitKit`, Linux `swift test` safe, flat static lookup tables to stay within 8 GB CI container), and namespace-sharded pure-Kotlin `OrbitL10n` (`android/core`).
   - Do NOT re-export `zh-Hans.ts` from `src/shared/src/index.ts` (`vite.config.ts` aliases `^@orbit/shared$` to `index.ts`); expose it on `@orbit/shared/i18n/zh-Hans` so Vite lazy-splits it on Web while `apiserver` imports it synchronously.
   - Strict message syntax: `{var}`, `{count, plural, =0 {...} one {...} other {...}}`, and indexed rich-text tags `<0>...</0>` (zero raw HTML).
   - Keep `copyLanguage.test.ts` enforcing zero non-English literals in hand-written product code (exempt only generated i18n directories and native language name tables in `locales.ts` / `help.ts`); update `AGENTS.md` §5.

2. Lock-safe server `'system'` locale resolution:
   - NEVER mutate `User` on `GET /users/me`.
   - Add `ClientVersion.locale String?` updated by `ClientVersionInterceptor` from `X-Orbit-Locale` (throttled per `(userId, kind, version, locale)`, skipping `IMPERSONATION`).
   - Add `DeviceToken.locale String?` updated via optional `POST /push/register` field and a dedicated non-rotating `PATCH /push/locale` endpoint (Android must NEVER re-call `POST /push/register`, which rotates `registrationKey` and clears notifications).
   - Add `EmailOutbox.locale String?`; resolve `SESSION_INVITE` for the invited guest first (inviter fallback) and `WELCOME` from signup `X-Orbit-Locale`/`Accept-Language` or inviting admin's locale.
   - Register every new Prisma write in `src/apiserver/src/common/db-write-inventory.ts`.
   - Refactor `PushService.deliver` to accept locale-parameterized builders and group `DeviceToken[]` by resolved `UiLanguage`.
   - For Feishu when `uiLanguage === 'system'` and no `ClientVersion.locale` exists, fall back to `FeishuApp.platform` (`FEISHU` -> `zh-Hans`, `LARK` -> `en`).

3. Strict human vs. agent boundary:
   - Never localize `/api/runner/*`, `RUNNER_LINK_INTERNAL_PORT`, `METRICS_INTERNAL_PORT`, MCP tool schemas/receipts, `SETTING_ROWS` English exports for `settingsView()`, or stored DB columns (`session.error`, task failure reasons, `owner_request.title`).
   - Attach `{ errorKey, errorParams }` on thrown `HttpException`s and translate only at human edges (HTTP exception filter excluding runner/internal ports, and Feishu `refusalWords(error, locale)` before `groupReason()` privacy scrubbing).
   - Derive display titles for system `OwnerRequest` kinds (`SETTINGS_CHANGE`, `BROWSER_SIGN_IN`, `WIKI_CREATE`, `GIT_IDENTITY`, `PROJECT_REOPEN`, `LANDING_POLICY_CHANGE`) dynamically from `(kind, payload)` in clients and push/Feishu builders.

4. Zero-flash boot & OS hooks:
   - Web: `theme-boot.js` sets `<html lang>` and `#boot .boot-cap` synchronously; `BootGate` awaits the initial locale chunk; Settings search matches both active locale and English; `preferences.changed` SSE + `storage` listener for live cross-device/tab sync.
   - macOS/iOS: synchronous per-account `UserDefaults` + App Group `RecentSessionsSnapshot` (`ShareHandoff.swift`) for both iOS & macOS `OrbitShare`; `CFBundleLocalizations` in all iOS/macOS `Info.plist` files; propagate `Environment(\.l10n)` & `Environment(\.locale)` to all 5 macOS scenes + `.commands`; re-register `UNNotificationCategory` action titles and localize `Notifications.swift` local alerts.
   - Android: synchronous `SharedPreferences`-backed `OrbitL10nStore` for Compose + background workers/receivers (`PushNotifications`, `OwnerRequestLaterReceiver`, `DriveUploads`, `ShareActivity`); wrap `LocalContext` with `createConfigurationContext`; re-upsert `NotificationChannel` titles on locale change; migrate existing UI strings out of `res/values/strings.xml`.

5. Parity-test-safe rollout order:
   - Phase 1: Foundation, catalog/codegen, `uiLanguage` preference/SSE, DB migrations, `PATCH /push/locale` + `X-Orbit-Locale`, boot plumbing, early Appearance switcher, shared date/number formatters.
   - Phase 2: Server-generated copy (Push, Emails, Feishu, Help Center categories/Ask, human-edge API errors, dynamic `OwnerRequest` titles).
   - Phase 3: Vertical domain-by-domain migration across Web + OrbitKit/OrbitApp/iOS + Android together, updating each domain's `*CopyParity*` tests in the same PR so all 273 parity tests stay green throughout.
   - Phase 4: Audit remaining `en-US` formatters, visual/layout QA in `en` and `zh-Hans`, and full cross-platform verification.

## Catalog API

Catalog files contain flat namespace-local message keys. Code generation validates both locales before emitting any files. Arguments are named, plural counts are numeric, and indexed tags represent renderer-owned text spans. English uses the `one` category for 1 and `other` otherwise. Simplified Chinese uses `other`; exact `=0` wins in either locale. Both locales carry the same selectors. Within a plural branch, `#` is shorthand for the nearest enclosing plural count argument. For example, `{count, plural, =0 {No keys} one {# key} other {# keys}}` is equivalent to using `{count}` inside each nonzero branch. Use ICU apostrophe quoting (`'#'`) for a literal hash inside a plural branch. Outside plurals, hashes are ordinary text. The segment formatter preserves tag boundaries and interpolated values as text, with no HTML rendering.

The locale matcher examines candidates in order, skips unsupported languages, and defaults to English if no candidate matches. Traditional Chinese candidates resolve directly to English. The English translator is available from the shared root; web imports the Chinese translator dynamically via the explicit package subpath. Server callers can import that same subpath synchronously. Native translators take the resolved locale explicitly and contain no UI framework dependencies.

## Verification

- Account-synced `uiLanguage` preference (`'system' | 'en' | 'zh-Hans'`, default `'system'`) is implemented end-to-end as a Tier 1 Personal setting, broadcast via `preferences.changed`, and exposed early under Settings -> Appearance (native labels `English` and `简体中文`, aligned with `HELP_LANGUAGES`) across Web, macOS, iOS, and Android, independent of Session Translation.
  - `settingsTiers.spec.ts`, `users-preferences.http.spec.ts`, `settingsChange` card label tests across Web/Swift/Kotlin, and live UI verification on Settings -> Appearance confirming instant switching without restart and cross-device/cross-tab sync.
- Single-source locale catalog (`src/shared/locales/{en,zh-Hans}/*.json`) and namespace-sharded codegen (`scripts/gen-i18n.mjs`) emit typed TS (`@orbit/shared/i18n/zh-Hans` lazy subpath), pure-Swift `OrbitL10n` (`OrbitKit`), and pure-Kotlin `OrbitL10n` (`android/core`) with `=0`/plural and `<0>...</0>` tag interpolation, `zh-TW`/`zh-HK`/`zh-Hant` falling back to `en` under `system`, and green CI integrity/freshness/anti-hardcoding checks.
  - `scripts/local-ci.sh` passes including `i18nCatalog.spec.ts`, `scripts/gen-i18n.mjs --check`, `copyLanguage.test.ts` (zero hand-written non-English literals), `i18n-match.fixture.json` parity across TS/`swift test`/Kotlin, and Vite build verifying `zh-Hans` is code-split out of the entry chunk.
- Zero-flash cold start and full OS integration work on all 4 clients: Web (`theme-boot.js`, `BootGate`, `<html lang>`, dual-language Settings search), macOS/iOS (synchronous `UserDefaults` + App Group `RecentSessionsSnapshot` for `OrbitShare`, all 5 macOS scenes + `.commands`, `CFBundleLocalizations`, `UNNotificationCategory` re-registration, local notifications), and Android (synchronous `OrbitL10nStore`, wrapped `LocalContext`, `NotificationChannel` updates, background workers/receivers, `ShareActivity`).
  - Web Vitest/Playwright cold-start and search tests; macOS/iOS Xcode builds and Simulator verification via Mac delegate (`OrbitShare` + menu bar + notifications); Android unit and instrumentation verification of cold start, live switch, and background notification channels.
- Server-generated human copy switches cleanly for explicit and `'system'` preferences without mutating `User` on reads: `ClientVersion.locale` (via `X-Orbit-Locale`, skipping `IMPERSONATION`), `DeviceToken.locale` (via non-rotating `PATCH /push/locale`), `EmailOutbox.locale` (guest-first for `SESSION_INVITE`), per-device-grouped Push alerts, Welcome/Invite emails (`<html lang>`), Feishu cards/replies (`refusalWords` before `groupReason`), Help Center categories/Ask, and human-edge API errors, while `/api/runner/*`, internal ports, MCP receipts, and stored DB columns (`session.error`, `owner_request.title`) remain strictly English.
  - Apiserver unit, Postgres, and snapshot suites pass (`db-write-inventory.spec.ts`, `en` + `zh-Hans` email snapshots, Push per-device locale grouping and non-rotating Android `PATCH /push/locale`, Feishu card and `/orbit/i` scrubber tests, and assertions that runner/agent routes stay English).
- All in-scope surfaces across Web (including `/admin/*`, `/s/:token`, `/help` chrome, signed-out app routes, and replacing hardcoded `'en-US'` date/number formatters), macOS, iOS, and Android render in `en` and `zh-Hans` with all 273 cross-client copy-parity tests converted to catalog-key parity and passing; public marketing/SEO pages (`/`, `/download`, `/privacy`) stay English-only.
  - Full Linux CI (`scripts/local-ci.sh`), macOS/iOS build & test via Mac delegate, Android unit/build suite, and visual verification screenshots across Web, macOS/iOS, and Android in both `en` and `zh-Hans`.
