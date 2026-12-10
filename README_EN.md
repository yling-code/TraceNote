# TraceNote (溯记)

[![CI](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml/badge.svg)](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml)
[![Windows Portable Release](https://github.com/yling-code/TraceNote/actions/workflows/release-portable.yml/badge.svg)](https://github.com/yling-code/TraceNote/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-155e5f.svg)](./LICENSE)

[简体中文](./README.md) · **English**

**PDF Handouts / Problem Books + Transcripts → Source-Linked 3-Layer Notes + Full Exercise Extraction & Mistake Queue + 3D Flashcards (Local-First)**

- Zero audio/video, no `ffmpeg`, no native C++ compilation — all data stays locally in `./data`, with a zero-install Windows Portable ZIP bundling Node 22 + Poppler
- Built-in zero-API-key Calculus demo course; a single text-only LLM key (e.g., DeepSeek) runs the complete text & exercise pipeline
- Every formula, takeaway, and quiz problem links back to exact source locations (`pdf:p2` / `transcript:03:46`), with 2-page lossless exercise batching, persistent 3-state mastery tracking, 3D flashcards, and dual Anki / Excel BOM CSV exports

[Screenshots](#screenshots) · [Key Features](#key-features) · [What's New in v0.2](#whats-new-in-v02) · [Quick Start](#quick-start) · [Providers](#provider-configuration-works-with-text-only-deepseek) · [Architecture](#architecture) · [CLI](#cli-commands) · [FAQ](#faq)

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
5. **3-State Mastery Queue & Per-Chapter "Generate More"**: Every question type (choice, fill-in-the-blank, short-answer, calculation/proof) features **Mastered / Review Again / Missed (Mistake Queue)** buttons backed by append-only `mastery.jsonl` with `dedupeHash` content rebinding across rebuilds, plus per-chapter **Generate More** (`questions-extra/`).
6. **High-Signal 3D Flashcard Studio + Dual Anki / Excel CSV Export**: Eliminates low-value boilerplate summary cards to focus on formulas, pitfalls, questions, and oral supplements, with **Include Core Concepts** and **Mistakes / Unmastered Only** toggles. Export either **Anki 2.1.55+ UTF-8 (no BOM) CSV** or **Excel-Readable CSV (UTF-8 BOM + plain text + formula-injection guard)**.
7. **Parent-Chapter Folding & Crash-Resilient Resume**: Long split chapters collapse cleanly under `parentTitle` groups across the Reader TOC, Quiz, and Flashcard filters; `bootId` heartbeats, exclusive locks, and cancel files guarantee zero double-charging on resume.

---

## What's New in v0.2

- **Exercise Workbook & Merged Exercise Page Mode**: Zero-LLM detection of problem density and answer key pages + manual whole-PDF or page-range overrides on both Import and Build screens; 2-page batch extraction with cross-page lookahead/lookbehind, 3-tier truncation fallback, and batch-level checkpoint resume.
- **Persistent 3-State Mastery & Extra Question Generation**: Parent/sub-chapter scope filter + `All / Mistakes & Unmastered / Mastered` segmented filter + per-chapter `Generate More` button persisted independently of chapter rebuilds.
- **Purified Flashcards & Dual CSV Formats**: Lightweight toggles (`Include Core Concepts`, `Mistakes / Unmastered Only`) and side-by-side **Export Anki CSV** vs. **Export Excel CSV (with BOM)** with a concise 1-line format guide.
- **Long-Textbook TOC Grouping & Scan Page Manual Recovery**: Collapsible parent-chapter TOC groups + clickable missing scanned page list with an inline **Manual Text Paste & Rebuild Chapter** workflow that preserves existing chapter IDs.
- **Read-Only Demo Defense-in-Depth & Windows Portable Release**: `COURSE_NOTES_READONLY_DEMO=1` enforces dual Core + API `403 READONLY_DEMO` guards while degrading mastery buttons to browser `localStorage` and client-side Blob CSV exports; GitHub Actions publishes self-contained Windows Portable ZIP bundles.

---

## Quick Start

### Option 1: Windows Zero-Install Portable ZIP (Bundled Node 22 + Poppler)

No Node.js, pnpm, Python, or Poppler installation required:

1. Download the latest `TraceNote-windows-portable-v*.zip` from [**GitHub Releases**](https://github.com/yling-code/TraceNote/releases);
2. **Extract the full archive** to any folder (verified in long paths containing spaces and non-ASCII/CJK characters);
3. Double-click **`启动溯记.bat`** — the bundled Node 22 + Poppler runtime starts locally and opens **`http://localhost:3000`** automatically.

> **Seamless Upgrades**: All courses, notes, and `mastery.jsonl` records are stored inside the `data/` folder next to `启动溯记.bat`. Copy `data/` into a newer portable release folder to keep 100% of your progress.

### Option 2: Run from Source (Requires Node.js >= 22 & pnpm)

- **Windows Double-Click Source Launcher**: Clone the repo and double-click **`一键启动.bat`** in the root directory.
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

# Generate more non-duplicate questions for a chapter (persisted in questions-extra/)
pnpm cli questions --course <courseId> --chapter ch_01 --count 5 --mock

# Inspect or set question mastery status (mastered / review / wrong / clear)
pnpm cli mastery --course <courseId> --set <questionId>:wrong

# Manually paste text for a scanned PDF page and regenerate only the affected chapter
pnpm cli manual-page --course <courseId> --source <sourceId> --page 6 --text "Rolle's theorem proof..." --regenerate --mock

# Export Anki 2.1.55+ CSV (no BOM) or Windows Excel-readable CSV (with UTF-8 BOM)
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
pnpm cli export --course crs_demo_calculus --format excel-csv --include-concepts --only-unmastered --out ./demo-excel.csv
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
  Yes. On Windows, extract the Portable ZIP from GitHub Releases and double-click `启动溯记.bat` to explore the built-in Calculus demo course immediately, or run free local estimation and offline Mock builds on your own PDFs.
- **What happens with scanned PDFs if I have no VLM key?**  
  TraceNote never crashes: it lists every missing scanned page in the chapter reader (click to jump to the PDF page) and provides an inline **Manual Text Paste & Rebuild Chapter** entry without shifting chapter IDs.
- **Are problem books or merged exercise pages still capped at 4–6 questions per chapter?**  
  No. Exercise pages (detected automatically or marked manually for the whole PDF / specific page ranges) run through a 2-page batch extractor that preserves sibling math problems and merges answer key pages.
- **What is the difference between Anki CSV and Excel-Readable CSV?**  
  - **Export Anki CSV** (`anki-csv`): **UTF-8 without BOM**, including Anki 2.1.55+ header directives (`#separator:Comma`, `#html:true`, `#deck:`) and MathJax formulas for one-click Anki Desktop import.
  - **Export Excel CSV (with BOM)** (`excel-csv`): **UTF-8 with BOM (`\uFEFF`)** + plain-text 3-column headers + formula-injection protection, opening cleanly on double-click in Windows Excel and WPS without garbled CJK characters.

---

## Credits & License

- **Built Collaboratively With**: **Gemini**, **Claude**, and **DeepSeek** (architecture & engineering, cross-model audit, UI redesign, and product evolution).
- **Chinese Documentation**: [README.md](./README.md)
- **License**: MIT © [yling-code](https://github.com/yling-code) — see [LICENSE](./LICENSE).
