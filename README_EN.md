# TraceNote (溯记)

[![CI](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml/badge.svg)](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml)
[![Windows Portable Release](https://github.com/yling-code/TraceNote/actions/workflows/release-portable.yml/badge.svg)](https://github.com/yling-code/TraceNote/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-155e5f.svg)](./LICENSE)

[简体中文](./README.md) · **English** · [Zero-API Agent Skill](./docs/AGENT_SKILL.md) · [Changelog](./CHANGELOG.md)

**PDF / Native PPTX Slides / Problem Books / Solution Manuals + Lecture Transcripts → Source-Linked 3-Layer Notes + Full Exercise Mistake Queue + 3D Flashcards (100% Local-First)**

- **Zero-Install Launch**: [**Download Windows Portable ZIP (GitHub Releases)**](https://github.com/yling-code/TraceNote/releases) — extract and double-click to launch silently in a standalone app window with a built-in zero-API-key Calculus demo course (dismissible locally without ever resurrecting, and restorable anytime in Settings)
- **v0.7.2 UX Polish & Fresh Media**: Cost Estimator deducts valid on-disk VLM page caches and clearly displays **cached vs. remaining VLM scans** (zero vision cost when all pages hit cache); Build tab adds one-click **Re-chapterize Keeping VLM Cache** to apply the latest front-matter/PPTX chaptering rules while **100% preserving VLM OCR caches, mistake history, and personal notes**; 3-pane Reader adds a **draggable split resizer** between Source and Notes (persisted width, double-click reset, auto-hidden on narrow screens & print)
- **v0.7.1 Post-release Reliability Patch**: Prevents 0-bitmap native-OMML/vector slides from entering the bitmap VLM queue or deadlocking Bridge dependencies; separates XML resource-limit bombs from real ZIP CRC corruption with per-slide/notes/rels local degradation; enforces `isVlmPageArtifactValid` (with `inputHash` + image fingerprint) across all VLM hydration paths; swaps slide-media directories via rollback-safe double rename; disambiguates colliding multi-source short citation prefixes reversibly
- **Native `.pptx` Courseware + Reader Navigation + Multi-Model Profiles & Focus Drill (New in v0.7.0)**: Zero-new-dependency pure-JS `.pptx` parser (extracts slide order, lists, tables, Office Math, embedded figures, and independent **speaker notes**; pure-image slides run VLM OCR & vision tutoring directly without `pdftoppm`); PDF & Slide readers feature **floating edge turn buttons, click-to-jump page input, and inertia-safe wheel boundary turning**; workbench adds **demo dismissal, course pinning, archive collapse, and category tags**; `/settings` supports saving up to 20 **Model Profiles** with one-click switching; Quiz adds **Focus Single-Question keyboard drill (`Space` / `1-3` / `←→`)** and **5 lightweight mistake reason tags** (never inflating SM-2 or heatmap)
- **Zero API Key Required (New in v0.5.0)**: Build entire books with $0 in API fees using your existing local coding agent subscription (Antigravity / Claude Code / Codex CLI / Cursor / Windsurf / Kimi CLI) via the compliant CLI bridge, or copy/paste single chapters & questions with web AI (ChatGPT / Gemini / Claude / DeepSeek) — zero unofficial proxies or token scraping
- **Built for Whole Textbooks & Problem Workbooks**: Stream 200 MB+ PDFs page-by-page, pick specific chapters to build, backfill official answers from a separate solution manual PDF by problem number, separate **Original Book Exercises** from **AI Practice Questions**, and **crop crisp high-res figures** directly beneath each problem stem
- **Exam Sprint & Knowledge Synthesis (New in v0.6.0)**: Built-in **Timed Mock Exam Studio** (chapter-balanced / mistake-pool / type-mix paper generator, countdown & flag sheet, manual subjective grading with atomic SM-2 sync, separate blank-paper & answer-key print/Markdown export), **12-Week Study Check-In Heatmap & Weak Chapter Diagnostics**, **`Ctrl+K` Full-Course Instant Search & Deduplicated Formula Handbook**, and **Same-Concept Question Variant Generation** (both API & Zero-API Bridge modes)
- **Complete Study & Sharing Loop, 100% Local Privacy**: Every formula and solution links back to exact pages (`pdf:p2` / `ppt:p3` / `答案册·p12` / `transcript:03:46`), paired with a **Single-Question AI Tutor**, **SM-2 Spaced Repetition Scheduling**, **one-click `.tracenote.zip` shareable course bundles**, 3D flashcards, Anki / Excel / Markdown exports, and white-paper exam printing
- **v0.6.2 Clean Chaptering & Question-Bank Hygiene**: Chaptering skips cover / copyright / preface / TOC / references / index bookmarks and front matter pages without touching real body chapters (such as `绪论` or `Introduction`); prompts forbid TOC / publisher metadata filler questions and allow honest `questions: []` on non-knowledge pages; soft-hide unwanted questions in the Quiz view (with Undo and an `已隐藏 N 题` restore panel), automatically excluded from mock exams, flashcards, global search, weak-chapter stats, mastery summaries, and Markdown exports

[Screenshots](#screenshots) · [Quick Start](#quick-start) · [Zero-API Free Mode](#no-api-key-build-full-books-free-with-your-ai-subscription) · [Key Features](#key-features) · [Models & Estimated Cost](#models--estimated-cost) · [FAQ](#faq) · [Changelog](./CHANGELOG.md) · [For Developers](#for-developers)

---

## Screenshots

![TraceNote Walkthrough: 12-Week Study Heatmap → Reader pdf:p2 Jump → Focus Single-Question Mode & Diagrams → Dark 3D Flashcard Flip](./docs/screenshots/demo-walkthrough.gif)

| Split Traceable Reader (Floating Turn Controls · Draggable Resizer · KaTeX & `pdf:p2` Jump) | Dark Graphite Theme · Built-In 3D Focus Flashcard Studio & Dual Export |
| :---: | :---: |
| ![Three-Layer Reader and PDF Jump](./docs/screenshots/02-reader-pdf-jump.png) | ![Dark Theme 3D Focus Flashcard Studio](./docs/screenshots/06b-dark-anki-studio.png) |

<details>
<summary>Show more HD screenshots (12-Week Heatmap Workbench / Focus Quiz & Mistake Tags / Light Flashcards / Dark Reader / Build & Cached VLM Estimate / Multi-Profile Settings)</summary>

| Course Workbench (12-Week Heatmap · SM-2 Due Badges · Pin/Archive · `.zip` Bundle) | Quiz & Mistake Queue (Book/AI Split · Focus Drill · Mistake Tags · Diagrams · AI Tutor) |
| :---: | :---: |
| ![TraceNote Course Workbench](./docs/screenshots/01-home-demo.png) | ![Chapter Quiz, Visual Diagram and AI Tutor Drawer](./docs/screenshots/04-quiz-page.png) |

| Light Mode 3D Flashcards (Filters + Anki CSV / Native Excel `.xlsx` Export) | Dark Graphite Reader (`Ctrl+K` Search / Formula Handbook + Scanned Page Paste) |
| :---: | :---: |
| ![Light Anki 3D Flashcard Studio](./docs/screenshots/05-anki-csv-preview.png) | ![Dark Theme Reader and Scan Warning](./docs/screenshots/06-dark-theme-scan-warning.png) |

| Build & Estimator (Keep-VLM Re-chapterize · Zero-API Bridge · Cached VLM Deduction) | Settings (Multi-Model Profiles · Fetch Model List · Connection Test · v0.7.2 Updates) |
| :---: | :---: |
| ![Build Tab Keep-VLM Re-chapterize, Zero-API Bridge and Cached VLM Estimator](./docs/screenshots/07-import-estimate-job.png) | ![Multi-Model Profiles, Connection Test and Update Checker](./docs/screenshots/08-settings-advanced.png) |

</details>

---

## Quick Start

### Option 1: Windows Portable ZIP (Zero-Install · Recommended)

No Node.js, Python, or Poppler installation required:

1. Download the latest `TraceNote-windows-portable-v*.zip` from [**GitHub Releases**](https://github.com/yling-code/TraceNote/releases);
2. **Extract the full archive** to a short local folder (e.g., `D:\TraceNote\` to stay well under Windows's 260-char path limit);
3. Double-click **`启动溯记.vbs`** (or **`启动溯记.bat`**) — starts the local server silently with zero console windows and opens a standalone app window (optionally double-click **`创建桌面快捷方式.vbs`** to create a custom-icon desktop shortcut);
4. Explore the built-in Calculus demo right away, or open **Settings** (`/settings`) to enter your API key and click **Test Connection** before importing your own course PDFs.

> - **Graceful Stop**: Click **Stop Local Server** at the bottom of `/settings`, or double-click **`停止溯记.bat`**.
> - **Lossless Upgrades**: All courses, notes, caches, and mastery logs live in the `data/` folder next to `启动溯记.vbs`. Copy `data/` into a newer portable release folder to keep 100% of your data.

### Option 2: Run from Source (macOS / Linux / Hand Repo URL to an AI Coding Agent)

Prerequisites: `Node.js >= 22`, `pnpm` (and Poppler `pdftoppm` if you need VLM OCR for scanned PDFs).

```bash
git clone https://github.com/yling-code/TraceNote.git
cd TraceNote
pnpm install
pnpm build
pnpm web:start
# Open http://localhost:3000
```

- **Windows silent launcher**: After installing dependencies, you can double-click **`启动溯记.vbs`** (or **`一键启动.bat`**) at the repo root, **`创建桌面快捷方式.vbs`** for a desktop shortcut, and **`停止溯记.bat`** to stop.
- **Poppler (`pdftoppm`, optional for scanned-page VLM OCR)**: Windows `winget install oschwartz10612.Poppler`; macOS `brew install poppler`; Linux `sudo apt install poppler-utils poppler-data`.

### Option 3: Docker Compose (Poppler Pre-Installed)

```bash
git clone https://github.com/yling-code/TraceNote.git
cd TraceNote
cp .env.example .env   # optional — API keys can also be configured in /settings
docker compose up -d --build
# Binds 127.0.0.1:3000 only; data persists under ./data
```

### Upgrading Without Data Loss

Open **Settings (`/settings`) → Version & Updates** and click **Check for Updates** anytime to compare against the latest GitHub Release and read release notes (100% manual on click — zero background network calls):

- **Windows Portable ZIP**: Extract the newer `TraceNote-windows-portable-v*.zip` to a new folder and copy your existing **`data/`** folder into it to keep 100% of courses, caches, mastery history, and config;
- **Source / AI Agent**: On Windows, double-click **`更新溯记.bat`** at the repo root (gracefully stops server → `git pull --ff-only` → `pnpm install` → `pnpm build` → restarts silently, leaving `data/` untouched). On macOS / Linux or via an AI Agent:
  ```bash
  git pull --ff-only && pnpm install && pnpm build
  ```
- **Docker Compose**:
  ```bash
  git pull --ff-only && docker compose up -d --build
  ```

---

## No API Key? Build Full Books Free with Your AI Subscription

Don't have an OpenAI-compatible API key? Starting in **v0.5.0**, TraceNote ships a **100% compliant Zero-API Subscription Bridge** (zero unofficial proxies, zero cookie scraping) that produces artifacts identical to the official API pipeline — and seamlessly interoperates if you later configure a paid API key to resume remaining chapters.

### Path A: Whole-Book Automation via Your Local Coding Agent (Recommended)

Works with **Antigravity, Claude Code, Codex CLI, Cursor, Windsurf, Kimi CLI**, or any local coding agent with terminal and file access:

1. Upload your PDF / transcript in the web UI (no API key needed) and open the course's **Build** tab;
2. Expand the **Zero-API Subscription Mode** panel and click **Copy Agent Command**, or tell your agent:
   > Read `docs/AGENT_SKILL.md` in this repo and use your active subscription model to parse, backfill answers, and finalize course `<courseId>` (or ingest `/path/to/book.pdf` first) with zero API keys.
3. Your agent drives the full CLI loop automatically:
   `pnpm cli ingest` (free offline parsing & chaptering) → `bridge list --json` (dependency-ordered queue with automatic sharding for oversized chapters) → `bridge export --render-png` (prompts + rendered PNGs for multimodal reading) → `bridge import --snapshot <hash>` (strict schema/citation/diagram validation + transactional rollback) → `bridge finalize` (post-OCR exercise reclassification + offline answer-key backfill + Anki flashcard rebuild).

See the complete agent playbook, strict JSON schemas, and self-correction guide in **[`docs/AGENT_SKILL.md`](./docs/AGENT_SKILL.md)**.

### Path B: Lightweight Copy/Paste with Web AI (ChatGPT / Gemini / Claude / DeepSeek)

Zero CLI required — works right inside the Windows Portable ZIP:

- **Single Chapter / Exercise Batch**: Open **Build** tab → **Manual Web AI Bridge** modal → copy the structured prompt & allowed citation refs → paste into your web AI → paste the JSON reply back to validate and import straight into the Reader & Quiz views (with automatic `<think>` stripping, LaTeX backslash repair, and field-path diagnostics);
- **Single-Question Solve / Diagram Only / Same-Concept Variants**: Click **Web AI** or **Bridge Variant** on any quiz card to solve an unanswered problem (official and user-edited answers are strictly protected against accidental overwrite), generate a tailored SVG/Mermaid diagram without touching existing answer text, or create same-concept practice variants (`question_variant:<questionId>`) with new numbers and phrasing.

---

## Key Features

1. **Three-Layer Source-Linked Notes + Native `.pptx` Slides & Ergonomic Reader Navigation (Upgraded in v0.7.0)**
   - Import lecture PDFs (including 200 MB+ textbooks), **native `.pptx` decks** (zero-dependency pure-JS extraction of slide order, lists, tables, Office Math, embedded figures, and independent **speaker notes**; pure-image slides run VLM OCR without `pdftoppm`, and legacy `.ppt` files show clear guidance), and/or transcripts (`.txt` / `.srt` / `.vtt`) to generate offline KaTeX-rendered notes with clickable page & timestamp citations (`pdf:p2`, `ppt:p3`, `transcript:03:46`);
   - Both PDF and Slide readers provide **floating edge turn buttons**, **click-to-jump page input** (`Enter`/`Esc`), and **inertia-safe wheel boundary page turning**.
2. **Workbench Governance (Dismiss Demo / Pin / Archive / Category) + Multi-Model Profiles (New in v0.7.0)**
   - Dismiss the built-in Calculus demo course locally so it never resurrects on restart (restorable anytime in `/settings`), and organize courses with **Pin**, **Archive Collapse**, and custom **Category** tags;
   - Save up to 20 named **Model Profiles** in `/settings` (e.g., primary DeepSeek + backup OpenAI/Gemini) with one-click switching, recursive API key masking, and profile-scoped connection tests / model listing.
3. **Full Problem-Book Extraction + Companion Solution Manual Auto-Backfill**
   - Automatically detect or manually mark exercise pages to extract every original problem losslessly (with an **Extract-Only** fast mode that skips blind AI guessing);
   - Import any standalone **Companion Answer Book (`answer_key`)** PDF or PPTX (whole-book or per-chapter, text or scanned) to stitch multi-page proofs, strip leading difficulty/tag metadata lines from brief answers, backfill official solutions by problem number, attach `答案册·pN` / `ppt:答案册·pN` page jumps, and skip re-running finished chapters.
4. **Original Book vs. AI Practice Split + Focus Single-Question Keyboard Drill & Mistake Tags + High-Res Cropping (Upgraded in v0.7.0)**
   - Top-level quiz switcher separates **All / Original Book Exercises / AI Practice Questions** and **List / Focus Single-Question** views: Focus Mode supports `Space` (flip answer), `1 / 2 / 3` (mastered / review / wrong), and `← / →` (next/prev) with strict input/modal/tutor-drawer guards; attach **5 lightweight mistake reason tags** (`concept`, `formula`, `calculation`, `diagram`, `approach`) and filter mistakes by reason without inflating SM-2 intervals or the study heatmap;
   - **Collapsed by default (no spoilers) + High-Res Figure Cropper**: expand original figure pages or PPTX slides inline on click and drag a rectangle on PDFs to crop clean textbook diagrams at high DPI directly beneath the question stem (up to 4 clean stem figures per question, visible before revealing the answer);
   - **All-discipline visual explanations**: renders adaptive Mermaid and whitelist-sanitized geometric SVG diagrams, plus a one-click **"Draw Diagram Only"** button per question that generates a tailored diagram while preserving official or edited answers untouched.
5. **Single-Question AI Tutor + On-Demand Vision Solve + Inline Editing & `Ctrl+V` Image Paste**
   - Built-in **"Ask AI Tutor"** multi-turn drawer on every question card: automatically attaches the stem, effective solution, and exact cited source pages (with optional original PDF page or PPTX slide image for VLM vision tutoring and graceful text fallback), and supports one-click atomic **"Save to Question Note"**;
   - Solve unanswered or diagram-heavy problems on demand via Vision LLM (both PDF & PPTX), or edit answers/explanations/notes inline and paste screenshots via **`Ctrl+V`** (permanently protected from rebuilds and backfills).
6. **Ebbinghaus / SM-2 Spaced Repetition Scheduling**
   - Mastery ratings automatically schedule next review intervals (`1d → 3d → growing up to 180d`) with due-date gating and idempotency protection so repeated clicks never inflate schedules;
   - Course cards on the workbench display a lightweight **Due Review** badge with one-click jump into the urgency-sorted **"Currently Due"** filter; 100% backward-compatible with pre-v0.4.0 `mastery.jsonl` without flooding due lists on upgrade.
7. **Whole-Course Shareable Bundles (`.tracenote.zip`) — Privacy-Safe Export & Zero-Key Import**
   - Pure-JS streaming ZIP exporter/importer (zero native deps, UTF-8 & ZIP64 read support) lets you share a complete course with classmates or migrate machines; private personal notes, manual edits, and mastery logs are **opt-in (unchecked by default)**, and API keys / `config.json` / `.env` / `jobs/` are **never** packaged;
   - Drag and drop any `.tracenote.zip` on the Home or Import page to restore notes, formulas, slide figures, quiz banks, cropped figures, and flashcards in seconds without an API key—always allocated a brand-new `courseId` with strict Zip Slip, symlink, Zip Bomb, and SHA-256 verification.
8. **Selective Chapter Build, Incremental Appending & Crash-Resilient Resume**
   - Drop an entire textbook or slide deck in once and check only the chapters or files you want to build now; append new PDFs, PPTX decks, or answer books anytime with zero duplicate billing on finished chapters or cached VLM pages.
9. **Timed Mock Exam Studio + 12-Week Study Heatmap & Weak Chapter Diagnostics (New in v0.6.0)**
   - The **Mock Exam** tab generates chapter-balanced, deduplicated timed papers filtered by chapter scope, origin (**Original Book / AI Practice**), mastery pool (**Needs Review / Due Today / Unmarked**), or strict question-type quotas; take exams with a countdown timer, flag buttons, and answer sheet, confirm subjective self-grading before syncing results atomically into the mistake book and SM-2 schedule, and export/print clean blank papers & answer keys separately;
   - Home workbench displays a **12-week (84-day) DST-aware study check-in heatmap** and streak KPIs backed by a compaction-proof activity log, while each course highlights **Top Weak Chapters** with one-click drill & targeted mock-exam launches.
10. **`Ctrl+K` Global Course Search + Formula Handbook + Same-Concept Question Variants (New in v0.6.0)**
   - Press **`Ctrl+K` / `Cmd+K`** anywhere inside a course to instantly search formulas, core concepts, derivations, pitfalls, and questions (including answers, explanations, and personal notes) with 1-click jumps to the reader, quiz card, or exact PDF/PPTX page; open the **Formula Handbook** modal to browse deduplicated course-wide formulas by chapter, export Markdown, or print A4 cheat sheets;
   - Generate 1–3 **same-concept practice variants** from any original problem (using either configured LLM APIs or the Zero-API `question_variant` bridge) that preserve the core concept while substituting numbers, functions, or question angles.
11. **High-Signal 3D Flashcards, Anki / Excel / Markdown Exports & Exam Print**
   - Keyboard-friendly 3D flashcard studio focused on formulas, pitfalls, and mistakes;
   - Export **Anki 2.1.55+ UTF-8 (no BOM) CSV**, **native styled Excel (`.xlsx`)** workbooks, **Markdown** notes & mistake books (Obsidian / Notion ready), or clean white-paper **Print / Save as PDF** exam sheets.

---

## Models & Estimated Cost

Configure keys in **Settings** (`/settings`, stored locally in `data/config.json`) and click **Test Connection** to verify in seconds — or click **获取列表 (Fetch List)** beside the model ID field to pull available models from `/models` into a searchable quick-pick panel (with `Esc` to close and manual typing still supported; if you change Base URL you must re-enter a plaintext API key so a saved key is never sent to a new address; providers without `/models` can be typed manually). **You can also run completely keyless via the Zero-API Subscription Bridge**:

| Setup | Best For | How to Configure | Typical Cost |
| :--- | :--- | :--- | :--- |
| **Zero-API Subscription Bridge (v0.5.0 · Free)** | Users with a **local Coding Agent** (Antigravity / Claude Code / Codex / Cursor) or **web AI** (ChatGPT / Gemini / Claude / DeepSeek) | No API key needed: follow [`docs/AGENT_SKILL.md`](./docs/AGENT_SKILL.md) with your agent, or copy/paste single chapters & questions in the Build / Quiz UI | **$0 (Zero API fees)** |
| **Text-Only LLM (Lowest Barrier)** | Text-layer PDFs & transcripts | Configure DeepSeek or any OpenAI-compatible text endpoint; leave VLM empty | ~¥0.5–¥2 per 200-page text PDF |
| **Text LLM + Vision LLM (Recommended)** | Scanned PDFs & dense formula/figure books | DeepSeek for text + separate Vision LLM (e.g., Qwen-VL / Gemini) | ~¥0.015 / scanned page (permanently cached once scanned) |
| **Single Multimodal LLM** | One vision-capable API key | Fill text endpoint and select "Reuse Text Model" for VLM | Provider standard rates |

> **No Vision Model for Scanned Pages?** TraceNote lists all missing scan pages with click-to-jump links so you can paste recovered text manually and regenerate just that chapter.

---

## FAQ

**Q: Can I use TraceNote without installing Node.js or paying for an API key?**
Yes. Download the Windows Portable ZIP from Releases and double-click `启动溯记.vbs` to explore the built-in Calculus demo immediately, or import your own textbooks and use the built-in **Zero-API Subscription Mode** copy/paste modals with ChatGPT / Gemini / Claude / DeepSeek web apps. If you run from source with a local coding agent (Claude Code / Codex / Antigravity / Cursor), hand it [`docs/AGENT_SKILL.md`](./docs/AGENT_SKILL.md) to process an entire book automatically.

**Q: If I import some chapters with the Zero-API Bridge and later add a paid API key, will finished chapters be re-billed or overwritten?**
No. Bridge artifacts share a unified canonical cache identity with the standard build engine, so resuming with real LLM/VLM API keys later automatically skips completed bridge chapters and cached VLM pages without duplicate billing or overwriting.

**Q: I have a separate Solution Manual PDF. Will adding it re-run my finished chapters?**
No. Open your course → **Build** tab → **Append Sources**, mark the solution PDF as **Companion Answer Book (`answer_key`)**, and run **Backfill Answers**. Existing chapters and VLM caches are skipped with zero duplicate billing.

**Q: How do I practice only original textbook problems without AI-generated review questions mixed in?**
Use the **Original Book Exercises** tab at the top of the Quiz page — mastery counts, filters, printing, and Markdown export all follow your selection.

**Q: Do I need to manually split a 200 MB textbook PDF by chapter before uploading?**
No. TraceNote streams uploads directly to disk, loads pages lazily via 256 KB HTTP Range chunks, and lets you select individual chapters to build first.

**Q: Does sharing a `.tracenote.zip` course bundle expose my API keys or personal notes?**
Never. Export uses a strict course-directory allowlist that never touches `data/config.json`, `.env`, `jobs/`, or `.lock`. Personal notes/overrides and mastery records are **unchecked by default** and only included if you explicitly opt in for personal backup.

**Q: What is the difference between Anki (CSV) and Excel (`.xlsx`) export?**
- **Anki (CSV)**: UTF-8 without BOM with Anki 2.1.55+ headers and MathJax formulas ready for Anki Desktop;
- **Excel (`.xlsx`)**: Native workbook with pre-sized columns, text wrapping, frozen pine-teal header row — opens cleanly on double-click in Excel or WPS.

---

## For Developers

<details>
<summary>Expand: Architecture / Read-Only Demo Mode / CLI / Real-API E2E Script</summary>

### Architecture

Three-package monorepo: `packages/core` (parsers, chaptering, job engine, answer-key backfill, exporters, atomic JSON/JSONL store), `packages/web` (thin Next.js App Router UI), and `packages/cli`. Zero native C++ dependencies. See [DECISIONS.md](./DECISIONS.md) for architectural ADRs.

### Read-Only Demo Deployment

Set `COURSE_NOTES_READONLY_DEMO=1` for public read-only demo deployments (all mutating API routes return `403 READONLY_DEMO`; quiz mastery falls back to browser `localStorage`).

### CLI Commands

```bash
# Zero-API Subscription Bridge workflow (full spec in docs/AGENT_SKILL.md)
pnpm cli -- ingest --title "Calculus I" --pdf ./lecture.pdf --content-mode auto --json
pnpm cli -- bridge list --course <courseId> --json
pnpm cli -- bridge export --course <courseId> --task lecture_chapter:ch_01 --render-png --out ./tmp-task.json --json
pnpm cli -- bridge import --course <courseId> --task lecture_chapter:ch_01 --file ./tmp-result.json --snapshot <snapshotHash> --json
pnpm cli -- bridge finalize --course <courseId> --json

pnpm cli status --seed-demo
pnpm cli status crs_demo_calculus
pnpm cli build --title "Calculus Workbook" --pdf ./workbook.pdf --content-mode exercise --exercise-pages "5-20" --estimate-only
pnpm cli build --title "Lecture 1" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock
pnpm cli build --title "Signals Slides" --pptx ./lecture-deck.pptx --mock
pnpm cli build --course <courseId> --pdf ./ch2-exercises.pdf --content-mode exercise --mock
pnpm cli questions --course <courseId> --chapter ch_01 --count 5 --mock
pnpm cli mastery --course <courseId> --set <questionId>:wrong
pnpm cli manual-page --course <courseId> --source <sourceId> --page 6 --text "Rolle's theorem..." --regenerate --mock
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
pnpm cli export --course crs_demo_calculus --format excel-xlsx --only-needs-review --out ./demo-mistakes.xlsx
```

### Real-API End-to-End Script

```powershell
$env:COURSE_NOTES_LLM_API_KEY="sk-your-deepseek-key"
$env:COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1"
$env:COURSE_NOTES_LLM_MODEL="deepseek-chat"
node scripts/e2e-real-api.mjs --pdf .\slides.pdf --transcript .\lecture.srt --trial
```

</details>

---

## Credits & License

- **Multi-Model Collaboration**: Built jointly with **Gemini**, **Claude**, and **DeepSeek** (architecture, cross-auditing, UI redesign, and iterative polish).
- **Changelog & Chinese Docs**: Full release history in [CHANGELOG.md](./CHANGELOG.md); Chinese README in [README.md](./README.md).
- **License**: MIT © [yling-code](https://github.com/yling-code) — see [LICENSE](./LICENSE).
