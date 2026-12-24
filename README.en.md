# <img src="site/brand-icon.png" width="32" height="32" alt="Worker Ant logo" /> Worker Ant

> **A self-hosted AI agent crew you command from your phone.**

![Demo: one message on WeChat, the report finished on your machine, a receipt sent back](site/images/demo-wechat-task.gif)

<sub>38-second recording (silent): a WeChat message → local execution → report and receipt.</sub>

Describe a task in plain language. It **actually** edits files, runs commands, and commits to git — **on your own machine**.
Deliverables are registered as first-class artifacts. And when you're away from your desk, one message on WeChat / DingTalk / Feishu gets you progress, approvals, and results.

**Execution stays on your machine. Your tasks never sleep.**

[中文](README.md) · [Contributing](CONTRIBUTING.md) · [License](#license)

---

## Why Worker Ant

| The problem                                                  | How most tools do it           | How Worker Ant does it                                                                                      |
| ------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| You need real work done, but your code can't go to the cloud | Cloud agents upload your repos | **Executes locally** — files and commands never pass through our servers; model endpoint is yours to choose |
| You want to check on a task while away                       | Only from your desk            | **Command it from IM**: WeChat / DingTalk / Feishu / WeCom / QQ                                             |
| Finished work is buried in chat logs                         | Output is a wall of text       | **Deliverables as first-class artifacts** — registered, rated, traceable                                    |
| You can't tell what the agent actually did                   | Black box                      | **Event sourcing** — every action auditable and replayable                                                  |

---

## Core capabilities

- **Faster first screen (v0.15.0)**: dashboard health uses `PRAGMA quick_check(1)` with a 15-second cache and parallel read-only IPC; task detail renders primary data first and loads project / task list / events / context / similar tasks in parallel. **Boundary**: the health card reports `quick_check=ok` truthfully; full `integrity_check` remains for tests and offline checks.
- **Steadier execution (v0.15.0)**: truncated steps no longer terminate a task; document completion gate requires real output; planning deadlock fixed; same-reason denials short-circuit with actionable advice; provider quota cooldown; temporary probe files are excluded from deliverables; proposals are never auto-applied; user emotion informs a calmer receipt tone and waiting reminders are bounded.
- **Controlled browser publishing 2.0 (v0.15.0)**: configurable origin allowlist with six default platforms (Toutiao / WeChat Official Account / Zhihu / Juejin / Jike / Baijiahao); built-in promotion templates, skill, append/update/week ledger (11 columns), pre-publish forbidden-term/boundary check; enhanced browser primitives (same-origin iframe, scroll/wait/keys, multi-file upload, limited Markdown rich text, click hit-test returning `covered_by`, safe multi-tab navigation, automatic exact replay after one user approval). **Boundary**: still signed-in session + three gates + per-publish confirmation + allowlist + stop on captcha/real-name/QR; not unattended auto-posting.
- **In-app purchase and self-service activation (v0.14.0)**: Settings → License & Activation offers five SKU cards → sandboxed checkout on mbd.pub → enter your order number and request the license → the app polls the Cloudflare pickup locker, then verifies signature, expiry, and device binding locally before activating (manual paste stays as a folded fallback). Team licenses are claimed per machine with the **same order number** (no fingerprint form, up to 20 devices, server-side over-issue check). **Issuance is still manual by the owner/admin, not instant auto-delivery**; the Cloudflare locker stores signed text only (no private key, no verification, no online license check); **revocation only stops cloud pickup — an activated offline license cannot be revoked remotely**
- **Task-category model selection (v0.14.0)**: planning / code / ui / design each have a model-category strength table (one source of truth); automatic selection picks by category strength; per-task / global pinned models always win and are not swapped by cost guardrails; create-form top-3 recommendations show category fit and weighted price; dropdown prefixes (`[preferred]/[strong]/[fallback]`) derive from the same source. Boundaries: rule-sorted, not guaranteed optimal; missing prices are `null`; category detection can be wrong and can be overridden manually
- **Cache, cost and step ledgers (v0.14.0)**: real provider cached / reasoning token readings (`cached_tokens` / `reasoning_tokens`), cache-friendly folding and discounted cost; bounded output with visible truncation; step-level context attribution + age-based folding (retrievable) + waste-step ledger; repeat-read and step-pace hints are advisory only; engine recompute enters the finalize main path and sits next to self-score. Boundaries: no generic "saves X%" claim; `run_compact=shadow/off` can roll back; `engine.quality_rubric` remains off by default (shadow ledger) and missing required dimensions never invent a score
- **Governance & UX (v0.14.0)**: skills recalled on demand (top-3 name + one-line purpose, zero match injects nothing) + skill funnel card; proposals dedupe across terminal states (1.5× evidence-delta gate) + pending evidence freshness review; preference/habit candidates daily (with source / count / conflict, pending only; ignored habits stored server-side); three duty modes with roles / weights actually taking effect; IM↔desktop real-time sync + commands to view tasks / pending approvals / replay / multi-select answers; quota-blocked IM messages survive (24h window, startup/inbound revival, visible in tray); self-healing judged per instance and start order; renderer lazy-load failure auto-recovery + friendly error page; deliverable version content fetched on demand; probe / background-log retention governance
- **Anonymous usage reporting (v0.14.0)**: packaged builds only, on by default, can be turned off in Settings (on startup and every 6 hours); five fields only — `install_id` (random UUID) / `app_version` / `platform` / `arch` / `license_tier`; no IP / UA / Cookie / hostname / license subject / project / task / file content; instances ≠ downloads; dev builds never report
- **Scheduled tasks closed loop (v0.13.0)**: the new-task dialog can schedule directly (once / every N minutes /
  daily / weekdays / weekly / monthly / custom cron); all three forms share Chinese priority labels, a period
  builder, Chinese date-time pickers and an optional timezone. One WeChat/IM sentence can create a schedule
  (parse → confirm → enable; missing clock time asks instead of defaulting to 9:00; high-risk content is saved as a
  draft pending authorization). Agents get `schedule_create` / `schedule_list` / `schedule_cancel`. A single
  `wa_schedules` table and engine backs generic schedules / project cron / position routines: tasks are created
  only when due, **missed runs are not backfilled**, a schedule fires at most once per slot, and 3 consecutive
  failures disable it
- **Evaluation rubric & model options (v0.13.0)**: an 8-archetype × 5-dimension rubric (correctness /
  completeness / traceability / efficiency / reliability) spells out each dimension's metric, evidence source and
  thresholds, with global < project < position < task overrides; `engine.quality_rubric` is **off by default**
  (shadow ledger first, existing 0–100 score unchanged, one-click rollback; missing required dimensions never
  invent a score). Per-task model override (resume path > task > project > global); the create form recommends a
  top-3 (one pick + one-line reason + price); model dropdowns only list available models
- **Memory receipts & transferable skills (v0.13.0)**: when a task finishes it asks whether the injected memory
  helped (`helped` / `misled`); the memory page shows receipt effect, and zero receipts show "no receipts yet"
  rather than 0. The positions page explains why skills are 0 and can bulk-draft skills (human approval required);
  the team library and Team bundles v3 support skills (imported as pending drafts); Skills supports paging / load
  more; the dashboard adds a Skill Usage Top 10
- **Startup animation (v0.13.0)**: the startup screen plays the WA animation (`loading.mp4`) completely at least
  once, then loops until the app is ready
- **Community sponsor slot (v0.13.0)**: shown only on Community when idle ≥5 min or a long background task ≥3 min;
  a plain-text card marked "Sponsored", one-click dismissible, never shown on Pro / Team / trial; no third-party
  scripts; anonymous events carry five fields only (no user / task / IP / UA / Cookie)
- **Auto-update resume (since v0.12.0)**: an interrupted download resumes from `.part` with exponential backoff and
  survives an app restart; sha512 is verified locally before handing off to the updater. The source still has to
  be reachable — resume is not a guarantee that a weak network will succeed
- **Real usage ledger & one-click budget pause (since v0.12.0)**: token / cost is shown cumulatively (calls / reruns
  included); when a budget pause hits, the first screen offers "raise to the suggested value and resume" in one
  click. The real hard gate (`token_gate_on_real_usage`) is off by default and can be enabled in Settings
- **Steadier execution, one-screen clarity (since v0.12.0)**: the watchdog scales with context size (capped at 3x); a
  failing endpoint is avoided for 10 minutes and cleared on the next success; paused jobs are no longer restarted;
  thinking models no longer mix with non-thinking fallbacks (HTTP 400); the task detail answers three questions on
  the first screen and shows the current model in plain language, refreshed during execution
- **One sentence is enough (since v0.11.0)**: speak a sentence on your phone (or send an IM message) and it becomes
  a task; the phone can pair, inspect tasks, approve, and collect results, with the same state as the desktop.
  Long/dialect voice input is not validated; failed transcription falls back to text honestly
- **Team bundles v2 (Team, since v0.11.0)**: a declarative bundle = workflow templates + role slots + positions;
  after install, enable positions explicitly (**install ≠ enable**), and a missing role falls back to
  "inherit / auto" with the fallback visible on the task
- **Cross-machine artifacts (Team, since v0.11.0)**: a completed remote task returns artifacts; landing validates
  sha1 / bytes, fences paths, and is idempotent for same-name-same-hash files. Bounded to 5 text/code files,
  ≤256 KiB each, ≤512 KiB total; missing pieces are reported (e.g. 2/3, with the oversized name), not counted as
  complete
- **Tool-output folding & context ledger (since v0.11.0, shadow)**: long output folds and the original is
  retrievable; Settings shows how many rows the compression layer scanned / could fold / how many characters were
  saved (character-based; no token or percentage claims). Shadow by default — it does not change model input
- **78 tools across 8 categories**: shell, file I/O, git, memory, search, MCP, subagents, device control…
- **Multi-agent**: automatic task decomposition; subagents (deploy / explorer / builder / verifier), debate, and swarm modes
- **Positions (roles)**: a position library with built-ins; tasks can be assigned to a position — and reassigned
  after creation (terminal tasks keep their history). Positions can **constrain execution** (tool allowlist / MCP /
  sandbox tier / dispatch participation); transferable lessons settle back into that position, are injected by
  relevance and counted on reuse, and mature ones can be promoted into rules / skills / knowledge — or revoked.
  A position profile shows what it has accumulated (Pro can export / import position knowledge packs; Team can
  pool them in the team library); task decomposition suggests a position but **never writes the assignment
  automatically**, and promotions / retirements are suggestions until you approve them — 27 built-in positions,
  and migrations never resurrect a deleted one
- **Project business knowledge**: project profiles form automatically (bootstrapped during the nightly absorption,
  switchable off); candidate domain packs are ranked by similarity with previews; multiple packs are injected in
  order of relevance to the current task
- **Memory & knowledge graph**: episodic / semantic / procedural / retrospective memory; the team library lets you
  preview shared items, and deleted (tombstoned) entries never enter the candidate list
- **IM-native**: WeChat / QQ / DingTalk / WeCom / Feishu — send a message to assign, track, approve, and receive;
  first contact greets you and offers help, ambiguous names are clarified before acting, and a position can be claimed
- **IM approval console** (Team): approve devices and answer cross-machine questions from a private chat; high-risk actions never reach your phone
- **Browser publishing**: acts inside **your already-signed-in** browser (Zhihu / Juejin / Jike). Three permission
  gates default to off, and the third gate still asks for **per-publish confirmation**; captchas, sliders, identity
  checks and login walls stop it and hand control back. Every action and screenshot is audited
- **Auto-update**: from v0.10.0 the app checks GitHub Releases; since v0.12.0 downloads resume after interruption
  (across app restarts); `latest*.yml`, installers and blockmaps live in the same release, and the in-package update
  manifest is the gate (no manifest, no check). v0.9.0 and earlier need one manual reinstall
- **Multi-machine collaboration** (Team): dispatch criteria are decided per task (only work that truly needs your local
  directory / attachments stays local) and offline peers are skipped; peers are scored against each task's required
  capabilities; remote progress is visible and failed parents cascade a stop to children
- **Knowledge travels with the task** (Team): a dispatch carries up to 5 knowledge cards / 150 tokens most relevant
  to the task; lessons from the remote run come back to the origin project as candidates for review. Position
  knowledge and lessons still never leave the local machine
- **Generic AI terminal access** (Team): discover and negotiate standard A2A agent cards, intent first with invoke fallback
- **Multi-account device clouds**: multiple Tuya accounts + Home Assistant + Midea / Mi Home provider descriptors
  with multi-field credentials (since v0.11.0; marked `[needs real-account verification]` in the UI — not claimed as
  supported until tested against a real account), with desired / actual / unknown read-back states
- **Bring your own model**: BYO key, point it at any OpenAI-compatible endpoint or your own gateway; the model page
  uses two rulers (usable / what it is missing); the catalog (2.4.0) is aligned to December 2026 (15 providers / 93 models) and a
  configuration advisor suggests changes daily — nothing lands until you accept it
- **Event-sourced engine**: pause / resume / replay, rateable deliverables, full audit trail; the outbound call log
  carries timestamps and probe markers
- **Model performance & self-reflection**: per-model task counts, success rate, p50/p90 tokens and average cost
  (insufficient samples say so; suggestions are correlation, not causation); repeated tool denials become rule
  proposals through a 6-hour scan — never auto-applied, with before/after review
- **Knowledge inbox**: four groups — lessons awaiting review / skills awaiting approval / domain packs ready to
  enable / proposals awaiting a decision; read failures never pose as zero
- **Dark theme**: system / light / dark with no first-paint flash; one token set, not a second skin

---

## Quick start

### Option 1: Installer (macOS / Windows / Linux)

Download the installer for your platform from [GitHub Releases v0.15.0](https://github.com/Reamy/worker-ant/releases/tag/v0.15.0); SHA-256 checksums are on the Release page:

- **macOS 13+ (Apple Silicon)**: `worker-ant-0.15.0-mac-arm64.dmg` (or `.zip`). Developer ID signed and Apple-notarized, so it opens without right-click workarounds.
- **Windows 10/11 (x64)**: `worker-ant-0.15.0-win-x64.exe`. **Not code-signed**; SmartScreen may warn about an unknown publisher — choose "More info → Run anyway".
- **Linux (x86_64)**: `worker-ant-0.15.0-linux-x86_64.AppImage` or `.deb`. **Not signed**; `chmod +x` the AppImage first.

**New in v0.14.0 (kept since)**: **in-app purchase and self-service activation** (5 SKUs + sandboxed checkout + order-number pickup + local signature verification; Team per-machine claim with the same order number, no fingerprint form; issuance remains manual, not instant auto-delivery); **task-category model selection** (planning / code / ui / design strength table; pinned models always win; top-3 with category fit); **cache, cost and step ledgers** (real cached tokens / discounted cost / output truncation / step-level context and age folding / waste ledger / engine recompute next to self-score); skills recalled on demand + funnel card; proposal cross-terminal dedupe and evidence freshness; preference candidates with evidence; three duty modes with real role / weight effect; IM↔desktop sync and approval commands; quota-blocked IM messages survive; self-healing per instance and start order; lazy-load auto-recovery; deliverable version content on demand; **anonymous usage reporting in packaged builds** (5 fields, on by default, can be turned off; instances ≠ downloads). **Already since v0.13.0**: scheduled-task closed loop (new-task dialog / one IM sentence / agent tools; missed runs are not backfilled, 3 consecutive failures disable the schedule); evaluation rubric (8 archetypes × 5 dimensions, off by default in shadow mode); per-task model override and create-form top-3 recommendation (dropdowns list available models only); memory receipts and position skill drafts, plus skills in the team library / Team bundles; startup loading animation; Community sponsor slot (dismissible, anonymous five-field events only). **Already since v0.12.0**: auto-update resume, real cumulative token / cost accounting and one-click budget-pause raise-and-resume, context-scaled watchdog, 10-minute endpoint avoidance, first-screen three-question task detail and current-model chip. **Already since v0.11.0**: one sentence becomes a task (voice / phone / IM, same state across devices, phone approval and results); Team bundles v2 (workflow templates + role slots, install ≠ enable, honest fallback); cross-machine artifacts (sha1 / byte validation, missing pieces reported); tool-output folding and a context-compression ledger (shadow by default; no unmeasured "X% saving"); Midea / Mi Home provider descriptors (marked `[needs real-account verification]`).

**v0.10.2 fix**: update download progress is shown in Settings (and mirrored to the macOS Dock); the restart path now finishes bounded cleanup before handing off to Squirrel, fixing "Restart now does nothing". **v0.10.1 fix**: the packaged ANS now falls back to `dist/data` for the recommended catalog, fixing the `500` when opening AI Models.

**The v0.2.0 installer crashes on first launch — do not use it.** v0.10.0 adds controlled browser publishing (three permission gates, per-publish confirmation, platform allowlist, stop-on-captcha), an auto-update channel through GitHub Releases (effective from v0.10.0; v0.9.0 and earlier need one manual reinstall), knowledge that travels with Team dispatches, a model catalog aligned to November 2026 with an accept-only configuration advisor, and a position lifecycle that suggests rather than auto-assigns. v0.9.0 already delivered checkable model performance, self-reflection proposals, dark theme and the four knowledge-inbox groups; v0.8.0 delivered project-owned experience, external-terminal authorization bounds and device automation rules; v0.7.0 delivered position capability cards and reassignment, `项目#name` in IM, three-step onboarding, dual deliverable ledgers, bounded relay trees, and position knowledge in the team library.

- Requirements: **macOS 13+ / Apple Silicon (arm64)**, **Windows 10/11 (x64)**, or **Linux (x86_64)**. No Intel Mac build yet.
- On first launch a **setup wizard** takes you through **three steps** to a first result: connect AI resources (model connection and ANS self-check on one screen) → choose or create a project → run your first task.

### Option 2: Run from source

```bash
# Requirements: Node.js >= 22, pnpm >= 9
pnpm install

# Terminal 1 — start the AI resource center (ANS)
pnpm dev:ans

# Terminal 2 — start the desktop app (run in macOS Terminal.app, not an IDE terminal)
#   ⚠ Terminal 1 must be started first: run.sh rebuilds the shared native module
#     better-sqlite3 for the Electron ABI, while ANS needs the Node ABI — the two
#     are mutually exclusive. See "About ANS".
cd apps/worker-ant-desktop && bash run.sh
```

On first launch a **setup wizard** takes you through **three steps**: connect AI resources (model connection and ANS self-check on one screen) → choose or create a project → run your first task in one sentence.

### About ANS (AI Resource Center)

The desktop app needs ANS to route models. **When running from source, start ANS first in a separate terminal: `pnpm dev:ans`** (it starts ANS with the Node ABI).

The desktop app has an on-demand auto-start, but **it does not work in source mode**: `run.sh` / `desktop:dev` rebuild the **shared** native module `better-sqlite3` for the **Electron ABI**, while ANS needs the **Node ABI** — the two are mutually exclusive, so auto-start **fails honestly and tells you to run `pnpm dev:ans` first** rather than hanging silently (a packaged build ships no ANS entry point and likewise falls back). Default port `27183`, overridable with `ANS_SERVER_PORT`. All desktop→ANS calls are **HMAC-signed outbound**.

---

## Three real use cases

1. **Weekly report automation** — "Summarize this repo's git commits from the past week into a report, grouped by module."
2. **Repo health check** — "Scan the whole repo for TODO/FIXME, group by file, and draft GitHub issues."
3. **Service watchdog** — "Check these services every 30 minutes and alert me on WeChat if anything is down."

(The template library ships more ready-to-run examples.)

---

## Architecture

```
┌──────────────────────────────────────────────┐
│  Desktop (Electron)                          │
│  ┌────────────┐   IPC   ┌──────────────────┐ │
│  │  renderer  │◀────────▶│  main process     │ │
│  │  (React)   │          │  · task engine    │ │
│  └────────────┘          │  · agent loop     │ │
│                          │  · memory / KG    │ │
│                          │  · IM adapters    │ │
│                          │  · deliverables   │ │
│                          └────────┬─────────┘ │
└───────────────────────────────────┼───────────┘
                                    │ signed (HMAC)
                          ┌─────────▼─────────┐
                          │  ANS :27183        │
                          │  model match / gw  │
                          └─────────┬─────────┘
                                    │
                          ┌─────────▼─────────┐
                          │  Your model        │
                          │  (OpenAI-compat)   │
                          └───────────────────┘
```

> The current main form is the **Electron desktop app: the whole engine runs inside the main process**. `apps/_archive/` holds a historical (pre-2026-08) web/server form and is excluded from build and release.

---

## Editions & pricing

| Edition                      | Price                                       | What you get                                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Community** (this repo)    | Free                                        | Full engine (3 concurrent · 1 project · 1 collaboration node), BYO key                                                                                                                                     |
| **Pro**                      | ¥99/mo · ¥899/yr                            | 8 concurrent, unlimited projects, 1 collaboration node; project knowledge export/import, **position knowledge export/import**, image & video understanding, long documents, domain packs, priority support |
| **Early bird lifetime**      | ¥1999 (first 100)                           | One-time purchase of Pro capabilities, forever                                                                                                                                                             |
| **Team (package)**           | ¥599/mo · ¥5990/yr (per package, ≤20 nodes) | 20 local accounts, up to 20 collaboration nodes; device discovery & control, AI terminal intent access, audit view & CSV export, shared team library, project-profile sharing                              |
| **Enterprise (self-hosted)** | Custom (planned — not yet available)        | Air-gapped deploy + SLA                                                                                                                                                                                    |

> **Buy**: [Mianbaoduo shop](https://mbd.pub/o/author-bW2ZlHFtZg==/work) — Pro monthly / annual / early-bird lifetime; Team package monthly / annual. Enterprise is not on sale yet. Inside the desktop app, Settings → License & Activation shows five SKU cards → pay on mbd.pub in a sandboxed checkout → enter your order number and request the license → the app polls the Cloudflare pickup locker and activates locally after signature, expiry, and device-binding checks (manual paste remains as a folded fallback). Team licenses are claimed per machine with the same order number (no fingerprint form; up to 20 nodes per package, with an expiry date). Issuance is still completed manually by the owner/admin, not instant auto-delivery; the Cloudflare locker stores signed text only, and revocation only stops cloud pickup — an activated offline license cannot be revoked remotely. The macOS app is now **Developer ID signed** (Team XRZNWLDU86) **and notarized** by Apple (notarytool `Accepted`, ticket stapled; the app inside the DMG and ZIP reports `accepted / Notarized Developer ID` to `spctl`). **It is now published**: [download v0.15.0](https://github.com/Reamy/worker-ant/releases/tag/v0.15.0) — macOS, Windows, and Linux installers are on that Release, with SHA-256 checksums listed there. From v0.10.0 the app can check for updates in-app; since v0.12.0 downloads resume after interruption; v0.9.0 and earlier have no update manifest and need one manual reinstall. The Windows and Linux builds are unsigned, so the OS may warn on first launch; no Intel Mac build yet. A 14-day Team-tier trial ships with the desktop app.
> **Privacy**: packaged builds send five anonymous usage fields by default (Settings → License & System can turn it off): `install_id / app_version / platform / arch / license_tier` (random UUID; no IP / UA / Cookie / hostname / license subject / project / task / file content); instances ≠ downloads. The Community-only sponsor slot sends five-field anonymous events (dismissible); ad click events use the same five-field boundary.
>
> Every capability above **is available in the desktop app today** (the tier gates ship in this repo and can be verified). Each edition also has eight-dimension capacity caps (registered devices / external terminals / A2A servers / knowledge cards per project / shared team memories / IM channels / task templates / device cloud accounts): Community 5 / 1 / 1 / 8 / 200 / 2 / 5 / 0 (Pro required), Pro 30 / 3 / 3 / 24 / 2000 / 5 / 30 / 2, Team 200 / 20 / 10 / 60 / unlimited / unlimited / unlimited / unlimited — **new additions only; existing records are never removed**. The cloud collaboration service is not released yet and this table will be updated when it is — no unreleased capability is advertised as a selling point. **This repository (desktop + engine) stays open source.** Prices are in CNY (¥).

---

## Community & contributing

- Issues & ideas: GitHub Issues
- Chat: Discord (coming soon)
- Guide: [CONTRIBUTING.md](CONTRIBUTING.md)

---

## License

[AGPL-3.0](LICENSE). Commercial multi-tenant use requires a separate commercial license — see [`COMMERCIAL_LICENSE.md`](COMMERCIAL_LICENSE.md).

---

<sub>Worker Ant System</sub>
