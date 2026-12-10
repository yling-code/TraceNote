# TraceNote (溯记)

[简体中文](./README.md) · **English**

> **A local-first, desktop-grade academic study workbench for university students, exam prep, and self-learners — turning PDF lecture handouts and course transcripts/subtitles into source-linked three-layer KaTeX notes, chapter quizzes, and interactive Anki flashcards.**  
> Low setup friction · Zero audio/video or native C++ compilation dependencies · Local filesystem storage (`./data`) · Strict source traceability · Built-in zero-API-key demo course.  
> **Credits**: Built collaboratively with **Gemini**, **Claude**, and **DeepSeek** (core architecture & full-stack engineering, cross-model audit, UI redesign, and real-course verification).

[Screenshots](#screenshots) · [Key Features](#key-features) · [Architecture](#architecture) · [5-Minute Quick Start](#5-minute-quick-start) · [Model Providers](#provider-configuration-works-with-text-only-deepseek) · [CLI](#cli-commands) · [FAQ](#faq) · [Roadmap](#v02-roadmap)

---

## Screenshots

**TraceNote** pairs an eye-friendly Light theme (*Alabaster & Pine Ink*) with a Dark theme (*Graphite Night Desk*), featuring a **single 48px unified workspace bar** and flat hairline-divided panes to maximize screen space for PDF pages, mathematical formulas, and flashcards:

| Clean Course Workbench (No Marketing Clutter) | Split Reader + Clickable Citation Page Jump |
| :---: | :---: |
| ![TraceNote Course Workbench](./docs/screenshots/01-home-demo.png) | ![Three-Layer Reader and PDF Jump](./docs/screenshots/02-reader-pdf-jump.png) |

| 3D Focus Anki Flashcard Studio (Raw CSV Collapsible) | Graphite Dark Mode & Scanned Page Fallback Notice |
| :---: | :---: |
| ![Anki 3D Focus Flashcard Studio](./docs/screenshots/05-anki-csv-preview.png) | ![Dark Theme Reader and Scan Warning](./docs/screenshots/06-dark-theme-scan-warning.png) |

| Chapter Quiz Practice & Instant Grading | Free Local Ingest, Cost Estimation & Layered Settings |
| :---: | :---: |
| ![Chapter Quiz Page](./docs/screenshots/04-quiz-page.png) | ![Import Estimate and Build Progress](./docs/screenshots/07-import-estimate-job.png) |

---

## Key Features

1. **Zero-API-Key Out-of-the-Box Demo**: On first launch, TraceNote seeds a complete read-only demo course (*Calculus Core Topics: Mean Value Theorems & Taylor Expansion*) with a 6-page bookmarked PDF (with formulas & simulated scan pages), a 14-minute transcript, 3 chapters of three-layer notes, 12 practice questions, and 49 Anki flashcards.
2. **Minimal Dependencies (No FFmpeg, No Whisper, No Native C++ Build)**: Runs purely on Node.js + local filesystem + JSONL index (`./data`). A single text-only LLM API key (e.g., DeepSeek) is enough to run the full text pipeline; scanned PDF pages gracefully warn instead of crashing, and adding a Vision LLM (VLM) + lightweight `poppler-utils` unlocks scanned/formula-dense page OCR.
3. **Cost-Transparent Ingest & Seamless Trial-to-Full Upgrade**: Uploading sources first runs a free local `ingest` step (PDF text/outline extraction, scan/formula page detection, deterministic chunking, cross-modal DP alignment) and estimates Chapter 1 trial vs. full-course cost. Trial Chapter 1 first, then run the full build — completed chapters are reused automatically via `inputHash` with zero duplicate API calls.
4. **Unified Split Reader with Single-Call Three-Layer Notes**: Each chapter generates **Summary / Formula Sheet / Full Notes** (rendered with offline KaTeX, including automatic recovery for bare subscripts/unwrapped formulas) plus chapter quizzes in a **single structured JSON LLM call**, guaranteeing consistency across views. Every bullet ends with inline citation badges (`pdf:p2`, `transcript:03:46`, or `推断` when unsupported) that jump straight to the exact PDF page or highlight the transcript segment.
5. **Verifiable Cross-Modal Alignment**: When both PDF handouts and transcripts are provided, alignment requires deterministic heading/keyword IDF evidence — below-threshold matches are dropped rather than hallucinated. Oral supplements also filter out high 3-gram overlap with slide text. Single-modality inputs automatically hide irrelevant panels.
6. **Crash-Resilient Checkpoint & Resume**: Built on a product-as-truth (`inputHash`) `JobEngine` with `bootId` heartbeats, exclusive locks, and cross-process cancellation. Restarting after a crash or kill automatically resumes unfinished chapters without repeating completed work.
7. **Interactive Quizzes & Tactile Anki Flashcard Studio**: Deduplicated chapter quizzes support interactive self-testing with instant explanations. The Anki studio offers both **Focus Deck** (3D card flip via click or Space, `←`/`→` navigation, random shuffle, direct jump to source PDF page) and **Grid Overview**, plus one-click **Anki 2.1.55+ RFC 4180 UTF-8 (no BOM) CSV** export.

---

## Architecture

> Note: Display branding is **TraceNote (`溯记`)**, while workspace package names (`@course-notes/core`, `@course-notes/cli`, `@course-notes/web`), environment variable prefixes (`COURSE_NOTES_*`), and the `./data` storage layout remain 100% backward-compatible.

```mermaid
flowchart TB
    subgraph Surfaces["Thin Delivery Surfaces (Zero Domain Business Logic)"]
        WEB["packages/web (TraceNote Web Workbench: Next.js App Router + offline pdfjs + KaTeX)"]
        CLI["packages/cli (course-notes build / status / export)"]
    end

    subgraph Core["packages/core (Pure TypeScript Library, Zero UI/C++ Dependencies)"]
        SHARED["@course-notes/core/shared (Browser-safe types / Zod schemas / CSV / Citation utils)"]
        FACADE["CourseNotesService (Single Public Facade)"]
        INGEST["Free ingest: PDF/Text parsing + Scan/Formula detection + Chunking + DP Alignment + Estimator"]
        BUILD["Paid build: VLM OCR + Single-call 3-layer Notes & Quiz + Deduplication + Anki Derivation"]
        ENGINE["Product-as-Truth JobEngine: inputHash + bootId heartbeat + Lock + Cross-process Cancel"]
        STORE["FSStore: Windows-safe atomic writes + Rebuildable JSONL index"]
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

## 5-Minute Quick Start

### Option 1: Windows One-Click Launch (Recommended on Windows)

Prerequisites: **Node.js >= 22** and **pnpm** (if missing, the launcher prints clear installation instructions and pauses instead of closing).

1. Clone or unzip this repository locally;
2. Double-click **`一键启动.bat`** in the repository root;
3. It checks Node/pnpm, installs dependencies if needed, incrementally builds when sources change, starts `127.0.0.1:3000`, waits for `/api/health`, and opens **`http://localhost:3000`** automatically.

> Manual local launch (Windows / macOS / Linux):
> ```bash
> pnpm install
> pnpm build
> pnpm web:start
> # Open http://localhost:3000
> ```

### Option 2: Docker Compose (Includes Lightweight `poppler-utils`)

The included `Dockerfile` is based on `node:22-slim` with lightweight `poppler-utils`, `poppler-data`, and basic CJK fonts preinstalled (**no `ffmpeg`**), bound to `127.0.0.1:3000`, persisting course data in `./data`.

```bash
# 1. Copy env template (optional — you can also configure keys later in /settings or try the demo first)
cp .env.example .env

# 2. Build and start in background
docker compose up -d --build

# 3. Open in browser
# http://localhost:3000
```

---

## Provider Configuration (Works with Text-Only DeepSeek)

Configure providers in the web UI under **Settings (`/settings`)** (saved to `data/config.json`, API keys automatically masked) or via root `.env` (see [.env.example](./.env.example)):

| Mode | Best For | Configuration |
| :--- | :--- | :--- |
| **1. Text-Only Mode (Lowest Barrier)** | Only a text LLM key (e.g., DeepSeek) | Set `COURSE_NOTES_LLM_API_KEY` (preset: DeepSeek). Text PDFs & transcripts run end-to-end; scanned pages show clear VLM fallback notices without crashing. |
| **2. Single Multimodal Provider** | `qwen-vl-max`, `gemini-2.5-flash`, `gpt-4o-mini`, or OpenAI-compatible gateways | Select preset and set VLM mode to Reuse Current Model (`COURSE_NOTES_VLM_MODE=same`). |
| **3. Split LLM + VLM (Best Value)** | Text via DeepSeek, scanned/formula OCR via Qwen-VL or Gemini | Set DeepSeek for LLM and choose Separate VLM (`separate`) with your vision endpoint & model. |

> **Scanned Page OCR Dependency**: When VLM OCR is enabled, local runs use `pdftoppm` (preinstalled in Docker; on Windows run `winget install oschwartz10612.Poppler` or `scoop install poppler`, on macOS `brew install poppler`, on Linux `sudo apt install poppler-utils poppler-data`). Missing `pdftoppm` degrades gracefully with install instructions.

---

## CLI Commands

```bash
# Seed demo course and inspect workspace status
pnpm cli status --seed-demo

# Free local analysis and cost estimation (0 API calls)
pnpm cli build --title "Probability Ch.1" --pdf ./slides.pdf --transcript ./lecture.srt --estimate-only

# Trial Chapter 1 (add --mock for offline zero-cost dry run)
pnpm cli build --title "Probability Ch.1" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock

# Inspect progress / cross-process cancel / checkpoint resume
pnpm cli status --job <jobId>
pnpm cli status --cancel <jobId>
pnpm cli build --resume <jobId>

# Export Anki 2.1.55+ RFC 4180 CSV
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
```

---

## Real-API E2E Script & Automated Checks

Run the full local verification suite:

```bash
pnpm build && pnpm test && pnpm lint && pnpm format:check
```

Run a real API end-to-end check against your own files via [scripts/e2e-real-api.mjs](./scripts/e2e-real-api.mjs):

```bash
COURSE_NOTES_LLM_API_KEY="sk-your-key" \
COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1" \
COURSE_NOTES_LLM_MODEL="deepseek-chat" \
node scripts/e2e-real-api.mjs --pdf ./slides.pdf --transcript ./lecture.srt --trial
```

---

## FAQ

- **Can I try TraceNote without an API key?**  
  Yes. Launch and open `http://localhost:3000` to explore the built-in Calculus demo course (PDF jumping, KaTeX notes, quizzes, 3D flashcards, and Anki CSV export), or use free local estimation and offline Mock mode when importing your own files.
- **What happens if a PDF is scanned images and I have no VLM key?**  
  TraceNote never crashes — it detects scanned pages and surfaces explicit fallback notices (`该页为扫描页，配置视觉模型（VLM）后可解析`) across the PDF viewer, chapter list, and cost estimator.
- **Will closing the window or killing the process mid-build charge me twice?**  
  No. Every VLM page and chapter artifact is persisted on disk keyed by `inputHash`. Restarting automatically resumes unfinished work with zero duplicate API calls.
- **How do I import the CSV into Anki? Why does Excel show garbled Chinese characters on Windows?**  
  Open **Anki Desktop (2.1.55+) -> Import** and select the downloaded `.csv` — Anki reads the `#separator:Comma`, `#html:true`, `#tags column:3`, `#notetype:Basic`, and `#deck:` headers automatically (formulas are converted to MathJax `\(...\)` / `\[...\]`). To keep Anki header directives intact, the CSV is strictly **UTF-8 without BOM**; double-clicking it in Windows Excel/WPS forces GBK decoding and looks garbled, so import it directly into Anki or inspect it in a UTF-8 editor/Notepad.

---

## v0.2 Roadmap

- Native **PPTX** slide & speaker notes parsing with slide-level citations
- Batch **photo / whiteboard image** import & chapter assignment
- Dedicated **problem-set extraction mode** for merged lecture + exercise PDFs
- Persistent mistake notebook & AnkiConnect incremental sync

---

## Credits & License

- **Built Collaboratively With**: **Gemini**, **Claude**, and **DeepSeek**.
- **License**: MIT © [yling-code](https://github.com/yling-code) — see [LICENSE](./LICENSE).
