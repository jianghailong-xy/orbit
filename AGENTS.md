# AGENTS.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## 5. Copy Is English

**Every word a person or an agent reads is English.**

That is every label a client draws (web, macOS/iOS, Android) and every sentence the server or a runner writes: errors, notifications, session titles, task comments, prompts.

- Design boards and task descriptions are often written in Chinese. That is the owner's working language, not the copy to ship: translate what you take from them.
- `src/web/src/copyLanguage.test.ts` counts the Chinese string literals in every product source file and fails on new ones.
- The one exception is the help center's article library: English is the source (`docs/help/<category>/<slug>.md`), and a translated copy ships beside it (`docs/help/<language>/<category>/<slug>.md`) for readers who choose that language. Those articles, and the language picker's own names for languages (English, 中文), are the only place another language ships; the help center's chrome stays English.

## 6. CI Verification

- **Linux CI jobs**: prefer `scripts/local-ci.sh` locally instead of waiting on GitHub Actions when iterating.
- **macOS and iOS tests and builds**: run them on a Mac via Orbit `delegate`, **not** on GitHub Actions. First choice is `needs: ["os:darwin"]`, which runs on a Mac attached to this session's own workspace: it builds your branch exactly as it stands, uncommitted edits included, and brings the SubAgent's edits back. It also commits the checkpoint and the returned edits onto your branch, so drop or squash those commits before you land. Fall back to the Mac mini workspace **`orbit-ws05`** (`workspace: "orbit-ws05"`: its own HEAD, text only, so the brief must carry the change) when no Mac is attached or the attached one lacks something the check needs (Xcode, `xcodegen`, a working Simulator, a few GB of free disk). Set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`, then run `swift test` in `src/macos/OrbitKit`, `swift build` in `src/macos/OrbitApp`, and `xcodegen generate` + Simulator `xcodebuild` (plus the `OrbitShare.appex` / App Group entitlement check) in `src/ios`.
- `.github/workflows/client.yml` runs only the Linux static audits (`font-tokens`, `nav-push`) and opt-in dispatch probes; do not use GitHub Actions for macOS/iOS build or test gates.
- Signed releases (macOS DMG, iOS TestFlight, Android APK) remain in `.github/workflows/release.yml`.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
