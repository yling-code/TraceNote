# TraceNote (溯记)

[简体中文](./README.md) · **English**

**PDF Handouts + Transcripts → Source-Linked 3-Layer Notes + Quizzes + 3D Flashcards (Local-First)**

- Zero audio/video, no `ffmpeg`, no native C++ compilation — all data stays locally in `./data`
- Built-in zero-API-key demo course; a single text-only LLM key (e.g., DeepSeek) runs the full text pipeline
- Every formula & takeaway links back to exact source locations (`pdf:p2` / `transcript:03:46`), with an interactive 3D flashcard studio and optional Anki CSV export

[Screenshots](#screenshots) · [Key Features](#key-features) · [Quick Start](#quick-start) · [Providers](#provider-configuration-works-with-text-only-deepseek) · [Architecture](#architecture) · [CLI](#cli-commands) · [FAQ](#faq) · [Roadmap](#v02-roadmap)

---

## Screenshots

| Split Traceable Reader (Click Citations to Jump to PDF Page) | Dark Graphite Theme · Built-In 3D Focus Flashcard Studio |
| :---: | :---: |
| ![Three-Layer Reader and PDF Jump](./docs/screenshots/02-reader-pdf-jump.png) | ![Dark Theme 3D Focus Flashcard Studio](./docs/screenshots/06b-dark-anki-studio.png) |

<details>
<summary>Show more screenshots (Course Workbench / Quiz Practice / Light Flashcards / Scanned Page Warning / Cost Estimator)</summary>

| Course Workbench | Chapter Quiz Practice & Instant Grading |
| :---: | :---: |
| ![TraceNote Course Workbench](./docs/screenshots/01-home-demo.png) | ![Chapter Quiz Page](./docs/screenshots/04-quiz-page.png) |

| Light Mode 3D Flashcards (Raw CSV Collapsed by Default) | Dark Theme Reader & Scanned Page Fallback Notice |
| :---: | :---: |
| ![Light Anki 3D Flashcard Studio](./docs/screenshots/05-anki-csv-preview.png) | ![Dark Theme Reader and Scan Warning](./docs/screenshots/06-dark-theme-scan-warning.png) |

| Free Local Ingest, Cost Estimation & Build Progress |
| :---: |
| ![Import Estimate and Build Progress](./docs/screenshots/07-import-estimate-job.png) |

</details>

---

## Key Features

1. **Zero-API-Key Demo Out of the Box**: First boot seeds a complete read-only Calculus demo course (6-page bookmarked PDF with formulas & simulated scan page, 14-min transcript, 3 chapters of 3-layer notes, 12 questions, and 49 flashcards) — try everything before entering any key.
2. **Minimal Dependencies & Local Privacy**: No `ffmpeg`, no `better-sqlite3` native compilation, all course files live under `./data`. Runs with a single text-only LLM key (e.g., DeepSeek); scanned PDF pages degrade gracefully with clear warnings, and adding a Vision LLM (VLM) + lightweight `poppler-utils` enables scanned/formula page OCR.
3. **Cost-Transparent Ingest & Trial-to-Full Upgrade**: Free local `ingest` parses, chunks, aligns, and estimates Chapter 1 trial vs. full-course cost before spending tokens. Upgrading from trial to full build reuses finished chapters via `inputHash` with zero duplicate API calls.
4. **Single-Call Three-Layer Notes & Inline Citations**: One structured JSON LLM call per chapter produces **Summary / Formula Sheet / Full Notes** (offline KaTeX rendering) plus chapter quizzes. Clicking inline end-of-sentence badges (`pdf:p2`, `transcript:03:46`, or `推断`) jumps directly to the PDF page or highlights the transcript segment.
5. **Verifiable Cross-Modal Alignment**: Alignment between PDFs and transcripts requires deterministic heading or keyword IDF matches — unsupported matches are dropped instead of hallucinated, and oral supplements filter out 3-gram slide restatements.
6. **Crash-Resilient Checkpoint & Resume**: Product-as-truth (`inputHash`) persistence with `bootId` heartbeats, exclusive course locks, and cross-process cancel files guarantees unfinished jobs resume cleanly without double-charging completed units.
7. **Built-In 3D Flashcard Studio + Optional Anki Export**: Study directly in the browser with **Focus Deck** (click/Space flip, `←`/`→` navigation, source page jump) and **Grid Overview**, or export standard **Anki 2.1.55+ RFC 4180 UTF-8 (no BOM) CSV**.

---

## Quick Start

### Option 1: Windows Double-Click Launch (Requires Node.js >= 22 & pnpm)

1. Clone or extract this repository locally;
2. Double-click **`一键启动.bat`** in the repository root (prints clear setup instructions if Node/pnpm is missing);
3. Dependencies install automatically, production assets build incrementally, and **`http://localhost:3000`** opens once ready.

> Manual terminal launch (Windows / macOS / Linux):
> ```bash
> pnpm install
> pnpm build
> pnpm web:start
> # Open http://localhost:3000
> ```

### Option 2: Docker Compose (Includes Lightweight `poppler-utils`, No `ffmpeg`)

```bash
# 1. Copy env template (optional — you can configure keys later in /settings or try the demo first)
cp .env.example .env

# 2. Build and start locally (bound to 127.0.0.1:3000, persisted in ./data)
docker compose up -d --build

# 3. Open http://localhost:3000
```

---

## Provider Configuration (Works with Text-Only DeepSeek)

Configure models in **Settings (`/settings`)** (stored in local `data/config.json`, API keys masked in UI) or via root `.env` (see [.env.example](./.env.example)):

| Mode | Best For | Configuration |
| :--- | :--- | :--- |
| **Text-Only Mode (Lowest Barrier)** | Only a text LLM key (e.g., DeepSeek) | Set `COURSE_NOTES_LLM_API_KEY` (DeepSeek preset). Text PDFs & transcripts run end-to-end; scanned pages show fallback notices without crashing. |
| **Single Multimodal Provider** | `qwen-vl-max`, `gemini-2.5-flash`, `gpt-4o-mini`, or local OpenAI-compatible gateways | Enter endpoint & key and set VLM mode to Reuse Current Model (`same`). |
| **Split LLM + VLM (Best Value)** | Text via DeepSeek, scanned/formula pages via Qwen-VL or Gemini | Set DeepSeek for LLM and choose Separate VLM (`separate`) with your vision endpoint & model. |

> **Scanned OCR Dependency**: Local VLM rendering uses `pdftoppm` (preinstalled in Docker; Windows: `winget install oschwartz10612.Poppler` or `scoop install poppler`, macOS: `brew install poppler`, Linux: `sudo apt install poppler-utils poppler-data`). Missing `pdftoppm` degrades gracefully.

---

## Architecture

> Workspace package names (`@course-notes/core`, `@course-notes/cli`, `@course-notes/web`), `COURSE_NOTES_*` env vars, and `./data` layout remain backward-compatible. See [DECISIONS.md](./DECISIONS.md) for full architecture rationale.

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
        BUILD["Paid build: VLM OCR + Single-call 3-layer Notes & Quiz + Deduplication + Flashcard Derivation"]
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

- **Can I try TraceNote without an API key?**  
  Yes. Launch and open `http://localhost:3000` to explore the built-in Calculus demo course, or run free local estimation and offline Mock builds on your own files.
- **What happens with scanned PDFs if I have no VLM key?**  
  TraceNote detects scanned pages and surfaces explicit fallback notices without crashing.
- **Will closing the window or hitting a timeout charge me twice?**  
  No. Every finished VLM page and chapter artifact is saved with its `inputHash`; resuming skips completed units with zero duplicate API calls.
- **How do I import the CSV into Anki? Why does Windows Excel show garbled text?**  
  In **Anki Desktop (2.1.55+)** choose **Import** and select the `.csv` — `#separator:Comma`, `#html:true`, `#deck:`, and MathJax formulas import automatically. Because Anki directives require **UTF-8 without BOM**, double-clicking the file in Windows Excel/WPS misreads it as GBK; import directly into Anki or inspect it in Notepad / a UTF-8 editor.

---

## v0.2 Roadmap

- **Problem-Set / Merged Exercise Extractor**: Detect exercise pages in merged PDFs or full problem books, split by problem number, link original answers/solutions, and lift the 4–6 questions/chapter cap
- **Spaced Mistake Queue**: Add *Know / Missed / Review Again* self-rating buttons for all question types (including short-answer & calculation) with persistent mistake review
- **Higher-Signal Flashcards**: Derive flashcards strictly from high-value formulas, pitfalls, and curated/missed questions instead of boilerplate summary points
- **Zero-Install Onboarding**: Read-only online Vercel Demo + GitHub Actions portable Windows Release bundle (bundled Node + Poppler)
- **Long-Textbook Ergonomics**: Group long split subchapters under parent chapters & list scanned pages with manual text paste recovery

---

## Credits & License

- **Built Collaboratively With**: **Gemini**, **Claude**, and **DeepSeek** (architecture & engineering, cross-model audit, UI redesign, and product review).
- **Chinese Documentation**: [README.md](./README.md)
- **License**: MIT © [yling-code](https://github.com/yling-code) — see [LICENSE](./LICENSE).
