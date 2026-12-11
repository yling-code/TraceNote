# TraceNote (溯记)

[![CI](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml/badge.svg)](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml)
[![Windows Portable Release](https://github.com/yling-code/TraceNote/actions/workflows/release-portable.yml/badge.svg)](https://github.com/yling-code/TraceNote/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-155e5f.svg)](./LICENSE)

[简体中文](./README.md) · **English**

**PDF Handouts / Problem Books + Transcripts → Source-Linked 3-Layer Notes + Full Exercise Extraction & Mistake Queue + 3D Flashcards (Local-First)**

- **Ready in One Double-Click**: [**Download Windows Zero-Install Portable ZIP (GitHub Releases)**](https://github.com/yling-code/TraceNote/releases) — runs silently with zero console windows and includes a built-in zero-API-key Calculus demo course
- **Built for Real Textbooks & Scanned Problem Books**: Append new PDFs to existing courses without re-running finished chapters; post-OCR exercise detection automatically switches scanned problem pages into 2-page lossless extraction; jump straight from quiz cards to source figures
- **Traceable Review & Local Privacy**: Every formula, takeaway, and quiz item links back to exact pages (`pdf:p2` / `transcript:03:46`); all data stays in `./data`, with built-in 3D flashcards plus Anki (CSV) & Excel (`.xlsx`) exports

[Screenshots](#screenshots) · [Quick Start](#quick-start) · [What's New in v0.2.2](#whats-new-in-v022) · [Key Features](#key-features) · [Providers](#provider-configuration-works-with-text-only-deepseek) · [Architecture](#architecture) · [CLI](#cli-commands) · [FAQ](#faq)

---

## Screenshots

| Split Traceable Reader (Click Citations to Jump to PDF Page) | Dark Graphite Theme · Built-In 3D Focus Flashcard Studio |
| :---: | :---: |
| ![Three-Layer Reader and PDF Jump](./docs/screenshots/02-reader-pdf-jump.png) | ![Dark Theme 3D Focus Flashcard Studio](./docs/screenshots/06b-dark-anki-studio.png) |

<details>
<summary>Show more screenshots (Course Workbench / 3-State Mastery Quiz / Light Flashcards & Dual CSV / Scanned Page Override / Exercise Estimator)</summary>

| Course Workbench | Quiz Practice with 3-State Mastery & Mistake Filter |
| :---: | :---: |
| ![TraceNote Course Workbench](./docs/screenshots/01-home-demo.png) | ![Chapter Quiz Page](./docs/screenshots/04-quiz-page.png) |

| Light Mode 3D Flashcards (Lightweight Filters + Dual CSV Export) | Dark Theme Reader & Scanned Page Missing List / Manual Paste |
| :---: | :---: |
| ![Light Anki 3D Flashcard Studio](./docs/screenshots/05-anki-csv-preview.png) | ![Dark Theme Reader and Scan Warning](./docs/screenshots/06-dark-theme-scan-warning.png) |

| Exercise Mode Setup, Free Ingest Estimation & Build Progress | Layered Provider & Environment Settings |
| :---: | :---: |
| ![Import Estimate and Build Progress](./docs/screenshots/07-import-estimate-job.png) | ![Model and Environment Settings](./docs/screenshots/08-settings-advanced.png) |

</details>

---

## Key Features

1. **Zero-API-Key Demo Out of the Box**: First boot seeds a complete read-only Calculus demo course (6-page bookmarked PDF with formulas & simulated scan page, 14-min transcript, 3 chapters of 3-layer notes, 12 questions, and purified high-signal flashcards) — explore everything before entering any key.
2. **Minimal Dependencies & Local Privacy**: No `ffmpeg`, no `better-sqlite3` native compilation; all course files and mastery logs live under `./data`. Runs with a single text-only LLM key (e.g., DeepSeek). Scanned PDF pages can be recovered via manual text paste + single-chapter rebuild, or OCR'd automatically with a Vision LLM (VLM) + `poppler-utils`.
3. **Full Exercise Workbook Extraction & Trial-to-Full Reuse**: Automatically detects dense problem pages and answer keys (or lets you mark an entire PDF or page ranges like `12-24, 35-42` as **Exercise Mode**). Extracts all problems in 2-page batches without the 4–6 questions/chapter cap, skipping finished chapters, VLM pages, and batches via `inputHash` with zero duplicate API calls.
4. **Single-Call Three-Layer Notes & Inline Citations**: Lecture chapters use one structured JSON LLM call to produce **Summary / Formula Sheet / Full Notes** (offline KaTeX rendering) plus adaptive chapter quizzes. Clicking inline badges (`pdf:p2`, `transcript:03:46`, or `推断`) jumps straight to the PDF page or highlights the transcript segment.
5. **3-State Mastery Queue, 4-Way Filter & Per-Chapter "Generate More"**: Every question type features **Mastered / Review Again / Missed (Mistake Queue)** buttons backed by `mastery.jsonl` with `dedupeHash` content rebinding across rebuilds, cleanly separated into **All / Mistakes & Review / Unmarked / Mastered** tabs (so new unmarked problems never flood your mistake queue), plus per-chapter **Generate More** (`questions-extra/`).
6. **High-Signal 3D Flashcard Studio + Anki (CSV) & Native Excel (`.xlsx`) Export**: Eliminates filler summary cards and clearly separates **All High-Signal**, **Mistakes & Review Only (excludes unmarked)**, and **All Unmastered**. Export **Anki 2.1.55+ UTF-8 (no BOM) CSV** or a **native styled `.xlsx` workbook** (column widths 42/68/24, `wrapText`, top alignment, bold pine-teal header, frozen row 1 — ready on double-click in Excel/WPS).
7. **Incremental Source Appending, Multi-PDF Grouping & Crash-Resilient Resume**: Append new PDFs, problem books, or transcripts to any existing course with zero re-runs on finished chapters; multi-PDF handouts and bookmark-less page-chunked PDFs automatically group by PDF filename; `bootId` heartbeats and exclusive locks guarantee zero double-charging on resume.

---

## What's New in v0.2.2

- **Strict Anti-Solving VLM OCR, Truncation Guard & Post-OCR Exercise Detection**: Upgrades VLM OCR prompts with strict transcription rules (never solve blanks, never hallucinate answers, preserve blanks as `____`, mark diagrams as `[插图]`) split by lecture vs. exercise pages; rejects `finish_reason === 'length'` truncated OCR outputs instead of caching half-pages; enables exercise outline boosting on empty scanned pages and automatically re-detects scanned exercise chapters right after VLM OCR.
- **Blank-Safe KaTeX Rendering & Figure Question Jump**: Sanitizes standalone `____` blanks inside TeX expressions into clean `\underline{\hspace{...}}` lines so fill-in-the-blank formulas never trigger KaTeX double-subscript errors; adds **Figure Question** badges and one-click **View Source Figure (p.N)** buttons plus prominent disclaimers on model-inferred answers (`answerInferred`).
- **Zero-Flash `pdftoppm` & Resilient LLM Schema/Prompts**: Adds `windowsHide: true` to all `pdftoppm` subprocess calls for flicker-free silent Windows builds; declares exact question enums in all 3 prompts and normalizes common Chinese/shorthand enum aliases, multi-line string `steps`, and omitted `full` objects.
- **Append New PDFs / Transcripts to Existing Courses (Zero Re-Runs)**: `/import` adds a **Create New Course / Append to Existing Course** switcher, and the Course **Build** tab adds a **+ Append Handouts / Exercises** entry. Only newly added sources are parsed and appended after existing chapters — preserving prior PDFs, VLM caches, notes, quizzes, and `mastery.jsonl` with zero duplicate API billing (even for legacy v0.1 courses), while new PDFs enjoy full v0.2 Exercise Mode.
- **Automatic Multi-PDF Filename Grouping & Accurate Section Copy**: Multiple PDFs or bookmark-less chunked PDFs automatically collapse under their PDF filename (`.pdf` stripped) in the Reader TOC and filters; home cards display accurate section/handout counts (`X/Y 节` or `N 份讲义 · X/Y 节`).
- **Strict Separation of Mistakes/Review vs. Unmarked Questions**: Quiz filters split into 4 crisp tabs (`All | Mistakes & Review | Unmarked | Mastered`), and Flashcards offer **Mistakes & Review Only** (strictly `wrong` + `review`, wrong-first, never mixing in unmarked new problems).
- **Native Styled Excel `.xlsx` Workbook Export**: Zero-native-dependency pure-JS OOXML `.xlsx` generator (`format=excel-xlsx`) with 3 columns (`正面（问题与公式）`, `背面（答案、解析与来源）`, `标签与章节`), column widths 42 / 68 / 24, `wrapText`, top vertical alignment, bold pale pine-teal header (`#E7F2F2`), and frozen header row 1 (while keeping `anki-csv` and `excel-csv` fully backward-compatible).
- **Zero-Black-Window Launch, Custom Geometric `.ico`, Desktop Shortcut & Graceful Shutdown**: Ships a custom 6-size (`16–256px`) `assets/tracenote.ico` (also synced as web favicon); pure-ASCII silent `.vbs` launchers start the background server with logs in `data/logs/server.log` and PID in `data/server.pid`, opening Chrome/Edge in standalone `--app=http://localhost:3000` window mode (falling back to the default browser, and raising a window without duplicating the server if already running); `创建桌面快捷方式.vbs` creates a desktop shortcut with `tracenote.ico`; `/settings` includes a local-only **Stop Local Server** button (strictly hidden & 403-blocked when `COURSE_NOTES_READONLY_DEMO=1`) alongside `停止溯记.bat`.
- **Exercise Workbook Batching & Scanned Page Manual Recovery**: Zero-LLM detection + manual overrides for exercise/answer pages with 2-page lossless batching; scanned pages without VLM support inline manual text paste + single-chapter rebuild.

---

## Quick Start

### Option 1: Windows Zero-Install Portable ZIP (Zero-Black-Window, Bundled Node 22 + Poppler)

No Node.js, pnpm, Python, or Poppler installation required:

1. Download the latest `TraceNote-windows-portable-v*.zip` from [**GitHub Releases**](https://github.com/yling-code/TraceNote/releases);
2. **Extract the full archive** to a reasonably short local folder (e.g. `D:\TraceNote\` to stay well under Windows's 260-char path limit; verified in paths containing spaces and CJK characters);
3. Double-click **`启动溯记.vbs`** (or **`启动溯记.bat`**) — starts the background server silently (no console window; logs saved to `data/logs/server.log`) and opens **`http://localhost:3000`** in Chrome/Edge standalone `--app=` window mode (or default browser). Double-clicking again while running raises a window without launching a duplicate server;
4. **Desktop Shortcut**: Double-click **`创建桌面快捷方式.vbs`** to create a desktop shortcut (`溯记 · TraceNote`) with the custom `assets/tracenote.ico`;
5. **Graceful Stop**: Click **Stop Local Server** at the bottom of `/settings` or double-click **`停止溯记.bat`** to terminate the process tree and clean `data/server.pid`.

> **Seamless Upgrades**: All courses, notes, and `mastery.jsonl` records are stored inside the `data/` folder next to `启动溯记.vbs`. Copy `data/` into a newer portable release folder to keep 100% of your progress.

### Option 2: Run from Source (Requires Node.js >= 22 & pnpm)

- **Windows Silent Launcher & Desktop Shortcut**: Clone the repo and double-click **`启动溯记.vbs`** (or **`一键启动.bat`**) to silently build on demand and open the standalone app window; double-click **`创建桌面快捷方式.vbs`** for a desktop icon; stop anytime via **`停止溯记.bat`** or `/settings`.
- **Manual Terminal Launch (Windows / macOS / Linux)**:
  ```bash
  pnpm install
  pnpm build
  pnpm web:start
  # Open http://localhost:3000
  ```

### Option 3: Docker Compose (Includes Lightweight `poppler-utils`, No `ffmpeg`)

```bash
# 1. Copy env template (optional — you can configure keys later in /settings or try the demo first)
cp .env.example .env

# 2. Build and start locally (bound to 127.0.0.1:3000, persisted in ./data)
docker compose up -d --build

# 3. Open http://localhost:3000
```

> **Read-Only Online Demo Mode**: Set `COURSE_NOTES_READONLY_DEMO=1` (enabled automatically on Vercel) to lock all mutating endpoints with dual-layer `403 READONLY_DEMO` protection while allowing full interactive reading, `localStorage`-backed quiz mastery, and client-side Blob CSV downloads.

---

## Provider Configuration (Works with Text-Only DeepSeek)

Configure models in **Settings (`/settings`)** (stored in local `data/config.json`, API keys masked in UI) or via root `.env` (see [.env.example](./.env.example)):

| Mode | Best For | Configuration |
| :--- | :--- | :--- |
| **Text-Only Mode (Lowest Barrier)** | Only a text LLM key (e.g., DeepSeek) | Set `COURSE_NOTES_LLM_API_KEY` (DeepSeek preset). Text PDFs, exercise workbooks, and transcripts run end-to-end; scanned pages support manual text paste + single-chapter rebuild. |
| **Single Multimodal Provider** | `qwen-vl-max`, `gemini-2.5-flash`, `gpt-4o-mini`, or local OpenAI-compatible gateways | Enter endpoint & key and set VLM mode to Reuse Current Model (`same`). |
| **Split LLM + VLM (Best Value)** | Text via DeepSeek, scanned/formula pages via Qwen-VL or Gemini | Set DeepSeek for LLM and choose Separate VLM (`separate`) with your vision endpoint & model. |

> **Scanned OCR Dependency**: Local VLM rendering uses `pdftoppm` (**pre-bundled in both the Windows Portable ZIP and Docker image**; when running from source: Windows `winget install oschwartz10612.Poppler`, macOS `brew install poppler`, Linux `sudo apt install poppler-utils poppler-data`).

---

## Architecture

> Workspace package names (`@course-notes/core`, `@course-notes/cli`, `@course-notes/web`), `COURSE_NOTES_*` env vars, and `./data` layout remain 100% backward-compatible with v0.1 data. See [DECISIONS.md](./DECISIONS.md) (D-01 to D-18) for full rationale.

```mermaid
flowchart TB
    subgraph Surfaces["Thin Delivery Surfaces (Zero Domain Business Logic)"]
        WEB["packages/web (TraceNote Web Workbench: Next.js App Router + offline pdfjs + KaTeX)"]
        CLI["packages/cli (course-notes build / status / export / questions / mastery / manual-page)"]
    end

    subgraph Core["packages/core (Pure TypeScript Library, Zero UI/C++ Dependencies)"]
        SHARED["@course-notes/core/shared (Browser-safe types / Parent groups / Mastery filters / Dual CSV / Citations)"]
        FACADE["CourseNotesService (Single Public Facade with built-in readOnly 403 guard)"]
        INGEST["Free ingest: PDF/Text parsing + Scan/Formula/Exercise/Answer detection + Chunking + DP Alignment + Estimator"]
        BUILD["Paid build: VLM OCR + 3-Layer Notes / 2-Page Exercise Batching + Extra Questions + Purified Flashcards"]
        ENGINE["Product-as-Truth JobEngine: Batch/Chapter inputHash + Text Hydration (manual>vlm>text) + bootId Lock"]
        STORE["FSStore: Windows-safe atomic writes + mastery.jsonl log + manual-pages overrides"]
    end

    WEB -.->|"Client components import only"| SHARED
    WEB -->|"Server / API routes call only"| FACADE
    CLI -->|"Calls only"| FACADE
    FACADE --> INGEST
    FACADE --> BUILD
    BUILD --> ENGINE
    FACADE --> STORE
    ENGINE --> STORE
```

---

## CLI Commands

```bash
# Seed demo course and inspect status (shows exercise chapters, mastery summary & missing scan pages)
pnpm cli status --seed-demo
pnpm cli status crs_demo_calculus

# Free local analysis & cost estimation with Exercise Mode and page ranges (0 API calls)
pnpm cli build --title "Calculus Workbook" --pdf ./workbook.pdf --content-mode exercise --exercise-pages "5-20" --estimate-only

# Trial Chapter 1 or single-chapter build (add --mock for offline zero-cost dry run)
pnpm cli build --title "Probability Ch.1" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock

# Append a new exercise PDF to an existing course (finished old chapters skip with 0 duplicate calls)
pnpm cli build --course <courseId> --pdf ./chapter2-exercises.pdf --content-mode exercise --mock

# Generate more non-duplicate questions for a chapter (persisted in questions-extra/)
pnpm cli questions --course <courseId> --chapter ch_01 --count 5 --mock

# Inspect or set question mastery status (mastered / review / wrong / clear)
pnpm cli mastery --course <courseId> --set <questionId>:wrong

# Manually paste text for a scanned PDF page and regenerate only the affected chapter
pnpm cli manual-page --course <courseId> --source <sourceId> --page 6 --text "Rolle's theorem proof..." --regenerate --mock

# Export Anki CSV, native formatted Excel (.xlsx), or legacy Excel BOM CSV (supports --only-needs-review)
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
pnpm cli export --course crs_demo_calculus --format excel-xlsx --only-needs-review --out ./demo-mistakes.xlsx
pnpm cli export --course crs_demo_calculus --format excel-csv --include-concepts --out ./demo-excel.csv
```

### Real-API E2E Script & Automated Checks

```bash
# Full build, test suite, lint, and format checks
pnpm build && pnpm test && pnpm lint && pnpm format:check

# Real API E2E check via scripts/e2e-real-api.mjs
COURSE_NOTES_LLM_API_KEY="sk-your-key" \
COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1" \
COURSE_NOTES_LLM_MODEL="deepseek-chat" \
node scripts/e2e-real-api.mjs --pdf ./slides.pdf --transcript ./lecture.srt --trial
```

---

## FAQ

- **Can I try TraceNote without Node.js or an API key?**  
  Yes. On Windows, extract the Portable ZIP from GitHub Releases and double-click `启动溯记.vbs` (zero-black-window silent launch) to explore the built-in Calculus demo course immediately, or double-click `创建桌面快捷方式.vbs` for a desktop icon.
- **If I append a second PDF to a course I already built, will Chapter 1 be re-run and charged again?**  
  No. Switching `/import` to **Append to Existing Course** (or clicking **+ Append Handouts / Exercises** on the Build tab) parses only the new files and appends new sections after existing chapters. Previously completed chapters (including legacy v0.1 courses) strictly match `inputHash` and skip with zero duplicate API calls, preserving all VLM caches and `mastery.jsonl` records.
- **What happens with scanned PDFs if I have no VLM key?**  
  TraceNote never crashes: it lists every missing scanned page in the chapter reader (click to jump to the PDF page) and provides an inline **Manual Text Paste & Rebuild Chapter** entry without shifting chapter IDs.
- **Are problem books or merged exercise pages still capped at 4–6 questions per chapter?**  
  No. Exercise pages (detected automatically or marked manually for the whole PDF / specific page ranges) run through a 2-page batch extractor that preserves sibling math problems and merges answer key pages.
- **What is the difference between Export Anki (CSV) and Export Excel (`.xlsx`)?**  
  - **Export Anki (CSV)** (`anki-csv`): **UTF-8 without BOM**, including Anki 2.1.55+ header directives (`#separator:Comma`, `#html:true`, `#deck:`) and MathJax formulas for one-click Anki Desktop import.
  - **Export Excel (`.xlsx`)** (`excel-xlsx`): **Native OOXML `.xlsx` workbook** with 3 clear columns, explicit column widths (42 / 68 / 24), `wrapText`, top alignment, bold pale pine-teal header, and frozen row 1 — opening cleanly on double-click in Windows Excel and WPS (legacy `excel-csv` also remains supported).

---

## Credits & License

- **Built Collaboratively With**: **Gemini**, **Claude**, and **DeepSeek** (architecture & engineering, cross-model audit, UI redesign, and product evolution).
- **Chinese Documentation**: [README.md](./README.md)
- **License**: MIT © [yling-code](https://github.com/yling-code) — see [LICENSE](./LICENSE).
