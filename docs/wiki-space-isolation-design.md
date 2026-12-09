# Wiki space isolation: each space is its own repository

Status: plan, 2026-12-04. Found while asking why the ndc-docs wiki showed Orbit's topic directory.

## What is wrong

A wiki space belongs to one repository (`wiki_space.repo_url_norm`). Two kinds of defect break that.

### A. Records of one repository reach another space's documents (most serious)

- The plan drafter is shown every project of the account, unfiltered (`src/apiserver/src/wiki/wiki-plan-job.ts:566-583`, printed as "all of the owner's projects" by `wiki-plan-materials.ts`).
- The plan gate accepts any project of the account (`wiki-plan.ts:1288-1310`).
- A section's material then reads those projects' owner turns and task comments with no space or workspace predicate (`wiki-docs-material.ts:322-349`, `searchRecords`).
- The contract requires the account-wide reading (`contracts/wiki.contract.json` `plan.jobs.materials`, `plan.gate.references`).

Production, 2026-12-03 (read-only queries):
- ai-hivelab (git.fcbox.com) plans 43 sections on the cbai project "CBAI AI 视觉内容平台 Phase 0 实施". Its documents cite 15 task comments of tasks run in the cbai workspace (gitlab.com/cross-border-ai), about cbai's COS storage, Nacos, Nginx and secrets. These are two different organizations.
- wikova-data's plan names 63 Orbit projects. Its documents cite 18 Orbit task comments and 4 Orbit session turns, e.g. "本地部署与验证必须在 `/root/orbit` 目录执行 `upgrade.sh`".

Possible, not yet traced:
- A merge in a project that spans two repositories sends repo A's commit range to repo B's space (`wiki-docs-follow.ts:307-322`).
- `wiki_propose` from a session whose workspace is unbound honours any `spaceId` of the owner (`wiki.service.ts:1041-1048`).

### B. Orbit's own shape is every space's shape

- **Extraction.** A space with no topics extracts against Orbit's 22 default topics, and a slug outside that table is dropped (`src/apiserver/src/wiki-worker/wiki-maintain.ts:71`, `:688`). In production nearly every entry of ndc-docs, cbai, ai-hivelab and wikova-data carries an Orbit slug.
- **Topics.** The articles plan seeds `WIKI_DEFAULT_TOPICS` into a topic-less space (`wiki-articles.ts:869-890`). It is the only writer of `wiki_topic`, so no space can have topics of its own.
- **Categories.** The six categories are a CHECK constraint (`migrations/0317_wiki_topic_articles`, `wiki_topic_category_chk`), are enforced server-side (`wiki-articles.ts:726-730`, `:1161`), and are hard-coded in Apple (`WikiArticles.swift:15-35`) and as Android's fallback (`WikiReadingLogic.kt:26-29`).
- **Membership.** The default topics' path patterns (`*.sql`, `package.json`, `test/`, `docs/wiki`…) claim other repositories' files. The text fallback has no floor (`wiki-articles.ts` ~320), which is how SQL DDL conventions were filed under "Wiki".
- **Repository reading.** Only `.go`, `.ts`/`.tsx` and `.swift` count as source (`src/runner-go/wiki_plan_repo.go:48-62`, `wiki-plan-repo.ts`). A Java/Scala/Python/SQL repository gets an empty code index, and the gate refuses every code reference into it (`wiki-plan-gate.ts:684-695`). The docs writer only recognizes Go/Swift/TS declarations (`wiki-docs-writer.ts:529-570`).
- **Branch and folder.** Follow jobs require a branch literally named `main` (`wiki-docs-follow.ts:247-249`); new design documents are seen only under `docs/` (`wiki_repo_ops.go:824`).
- **Prompts and constants.** "You are Orbit's technical writer" (`wiki-docs-writer.ts:28`), Orbit contract vocabulary in examples, "and Orbit" in the plan header, a mandatory `[agents]` category, `/root/orbit/` as the only stripped checkout path (`wiki-articles.ts:71`), and a command list without `mvn`/`gradle`/`pytest` (`wiki-dossier.ts:728`).
- **Platform knowledge.** Agents in a customer repository run into Orbit's own rules ("Bash run_in_background is blocked by Orbit hook"), and extraction files those as the repository's knowledge: 42 entries in ai-hivelab and 68 in cbai.

Checked and correctly scoped: session → space routing, `wiki_search`/`wiki_get` from a session, `<orbit_wiki_context>` push, neighbours, and plan materials other than projects.

## Decisions (recommended default first)

- **D1. Which projects belong to a space.** (a, recommended) A project of which one codebase's normalized URL is the space's repository, or of which a task's session ran in a workspace bound to the space. (b) Codebase match only. (c) Session match only. The same rule serves the plan materials, the gate, the material search and the follow job.
- **D2. A space with no topics.** (a, recommended) No defaults. Extraction gets an empty topic table and names its own short slug, which is kept. The articles plan derives the space's topics, their titles and categories from its entries, with the System model. (b) A small neutral set (Architecture, Operations, Testing…). Orbit's space keeps the 22 topics it already stores, since "a space that has topics keeps them".
- **D3. Categories.** (a, recommended) Per space: a topic carries its category key and title. The CHECK constraint goes, and the directory is built from the space's own categories. Clients draw the server's title. (b) Keep six fixed categories with neutral names.
- **D4. Knowledge about Orbit itself in a customer space.** (a, recommended) Extraction treats a rule of the Orbit platform (its tools, hooks, landing, evidence) as off-topic for a repository that is not Orbit. Existing entries are listed for the owner to retire, not retired automatically. (b) Keep them and file them under an "Agent environment" topic.
- **D5. Language of extracted knowledge.** Unchanged in this project (English, as today). Raised separately with the owner.

## Plan

1. **Stop the leak (A).** Scope projects to the space by D1 in plan materials, the plan gate, `searchRecords` and the follow job. Trace and fix the two suspected paths. Change `plan.jobs.materials`, `plan.gate.references`, `docs.material.search` and `docs.follow.space` in the contract.
2. **Clean the leaked data.** A one-off owner-run tool with dry-run: withdraw document sentences whose footnotes cite turns or comments outside the space's scope, drop out-of-scope projects from the current plans (a new plan version), and rebuild the affected documents. Spaces: ai-hivelab, wikova-data, and any other the dry run finds.
3. **Per-space structure (B, D2, D3).** Empty topic table for extraction; topics and categories derived from a space's entries; drop `WIKI_DEFAULT_TOPICS` seeding and the category CHECK; membership patterns only from the space's own topics, with a floor on the text fallback; clients draw server categories.
4. **Re-structure the four affected spaces.** Remove the seeded topics and their articles in ndc-docs, cbai and ai-hivelab; clear Orbit slugs from entries in all four; derive topics; rewrite articles.
5. **Read any repository.** Language-neutral source detection and declaration extraction (at least Java, Kotlin, Scala, Python, SQL, plus the current three); the repository's real default branch for follow jobs; design documents wherever the plan's `Docs:` lines point; generic checkout-path stripping; neutral prompts and examples.
6. **Platform knowledge (D4).** Off-topic rule in extraction for non-Orbit repositories, and an owner review list of existing entries.

Steps 1 → 2 are urgent and go first. 3 → 4 depend on each other. 5 and 6 are independent of 3–4.
