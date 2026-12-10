# 溯记 · TraceNote

**简体中文** · [English](./README_EN.md)

**PDF 讲义 + 逐字稿 → 可跳页溯源的三层笔记 + 题库 + 3D 翻卡（纯本地运行）**

- 零音视频、零 `ffmpeg`、零原生 C++ 编译依赖，数据全存在本地 `./data`
- 内置免 API Key 示例课，打开即体验；接入单个 DeepSeek 文本 Key 即可处理文本 PDF
- 每条公式与要点附原文引用（`pdf:p2` / `transcript:03:46`），点击直达原页；支持内置 3D 翻卡与 Anki CSV 导出

[界面速览](#界面速览) · [核心特性](#核心特性) · [快速启动](#快速启动) · [模型配置](#模型配置支持纯-deepseek) · [系统架构](#系统架构) · [CLI](#cli-命令行工具) · [FAQ](#常见问题-faq) · [v0.2 路线图](#v02-roadmap)

---

## 界面速览

| 三栏溯源阅读器（点击引用直达 PDF 物理页） | 暗色石墨夜读台 · 内置 3D 专注翻卡 |
| :---: | :---: |
| ![三栏溯源阅读器与公式速查](./docs/screenshots/02-reader-pdf-jump.png) | ![暗色主题 3D 闪卡专注翻面](./docs/screenshots/06b-dark-anki-studio.png) |

<details>
<summary>展开查看更多界面截图（课程工作台 / 按章刷题 / 亮色闪卡 / 扫描页降级提示 / 费用预估）</summary>

| 课程工作台 | 按章刷题与实时判题解析 |
| :---: | :---: |
| ![溯记课程工作台](./docs/screenshots/01-home-demo.png) | ![按章刷题页](./docs/screenshots/04-quiz-page.png) |

| 亮色模式 3D 翻卡（原始 CSV 默认收起） | 暗色阅读器与扫描页降级提示 |
| :---: | :---: |
| ![亮色 Anki 闪卡工作台](./docs/screenshots/05-anki-csv-preview.png) | ![暗色主题阅读器与扫描页降级提示](./docs/screenshots/06-dark-theme-scan-warning.png) |

| 免费本地切章预估与构建进度监控 |
| :---: |
| ![导入预估与构建进度](./docs/screenshots/07-import-estimate-job.png) |

</details>

---

## 核心特性

1. **零 API Key 开箱体验**：首次启动自动载入内置示例课《高等数学核心专题：微分中值定理与泰勒展开》（6 页带书签/公式/模拟扫描页 PDF + 14 分钟逐字稿 + 3 章三层笔记 + 12 道题 + 49 张闪卡），不填任何密钥即可完整试用。
2. **极简依赖，纯本地隐私存储**：不装 `ffmpeg`、不编译 `better-sqlite3`，全部课程数据保存在本地 `./data` 目录。仅配一个 DeepSeek 文本 Key 即可运行；遇纯扫描页优雅降级提示不崩溃，配置视觉模型（VLM）+ 轻量 `poppler-utils` 即可自动识图转 LaTeX。
3. **费用透明 & 试跑无缝升级全课**：导入后先本地免费切章与费用预估，支持「先试跑第 1 章」满意再跑全课；基于 `inputHash` 自动跳过已完成章节与 VLM 页面，零重复扣费。
4. **单次生成三层笔记 + 精准溯源跳页**：每章通过单次结构化 LLM 调用产出 **精简提要 / 公式速查 / 完整笔记**（离线 KaTeX 渲染）与配套习题，句尾内联引用（`pdf:p2` / `transcript:03:46` / `推断`）点击直达原页或逐字稿高亮段落。
5. **可证伪跨模态对齐**：同时上传讲义与逐字稿时，仅保留命中章节标题或关键词 IDF 阈值的对齐段落，并对口头补充做 3-gram 重叠率过滤，宁可少绝不编造；单模态输入自动隐藏无关面板。
6. **崩溃自愈与断点续跑**：基于「产物即真相（`inputHash`）」+ `bootId` 心跳 + 排他锁 + 跨进程取消文件，中途关闭窗口、报错或重启后点击续跑，已完成单元严格零重复调用。
7. **内置 3D 翻卡工作台 + 可选 Anki CSV 导出**：无需安装 Anki 即可在网页端用 **专注翻卡（点击/空格翻面、`←`/`→` 切卡、点击页码跳回原文）** 与 **网格总览** 复习；同时支持一键导出标准 Anki 2.1.55+ UTF-8（无 BOM）三列 CSV。

---

## 快速启动

### 方式一：Windows 双击启动（需 Node.js >= 22 与 pnpm）

1. 克隆或下载解压本仓库到本地；
2. 双击根目录 **`一键启动.bat`**（缺失 Node/pnpm 时会打印中文安装指引并暂停不闪退）；
3. 脚本自动按需安装依赖、增量构建并拉起 `127.0.0.1:3000`，就绪后自动打开 **`http://localhost:3000`**。

> 终端手动启动（Windows / macOS / Linux）：
> ```bash
> pnpm install
> pnpm build
> pnpm web:start
> # 浏览器打开 http://localhost:3000
> ```

### 方式二：Docker Compose（内置 `poppler-utils`，不含 `ffmpeg`）

```bash
# 1. 复制环境变量模板（可选：跳过也可先体验免 Key 示例课，后续在网页 /settings 填写 Key）
cp .env.example .env

# 2. 构建并后台启动（仅绑定本机 127.0.0.1:3000，数据持久化至 ./data）
docker compose up -d --build

# 3. 浏览器打开 http://localhost:3000
```

---

## 模型配置（支持纯 DeepSeek）

打开网页端 **「模型设置」(`/settings`)** 配置（保存在本地 `data/config.json`，页面自动脱敏密钥），或通过根目录 `.env` 配置（详见 [.env.example](./.env.example)）：

| 模式 | 适用场景 | 配置要点 |
| :--- | :--- | :--- |
| **纯文本模式（最低门槛）** | 只有 DeepSeek 等文本模型 Key | 只填 `COURSE_NOTES_LLM_API_KEY`（预设选 DeepSeek）。文本 PDF + 逐字稿完整跑通；扫描页自动显示降级提示不崩溃。 |
| **单多模态模型通配** | `qwen-vl-max` / `gemini-2.5-flash` / `gpt-4o-mini` 或本地聚合网关 | 填模型地址与 Key，VLM 选「复用当前模型（`same`）」。 |
| **LLM + VLM 拆分（推荐性价比）** | 文本走 DeepSeek，扫描/公式页走 Qwen-VL 或 Gemini | 文本模型选 DeepSeek，VLM 选「独立视觉模型（`separate`）」并填视觉模型信息。 |

> **扫描页识图依赖**：启用 VLM 识图时需本机有 `pdftoppm`（Docker 镜像已内置；Windows 可执行 `winget install oschwartz10612.Poppler` 或 `scoop install poppler`，macOS 执行 `brew install poppler`，Linux 执行 `sudo apt install poppler-utils poppler-data`）。未安装时不崩溃，会提示安装方法或降级纯文本模式。

---

## 系统架构

> 底层 Workspace 包名（`@course-notes/core`、`@course-notes/cli`、`@course-notes/web`）、环境变量前缀（`COURSE_NOTES_*`）与本地 `./data` 存储契约保持向后兼容，完整架构决策见 [DECISIONS.md](./DECISIONS.md)。

```mermaid
flowchart TB
    subgraph Surfaces["交付入口（薄壳层，零核心业务逻辑）"]
        WEB["packages/web (溯记 · TraceNote Web 工作台：Next.js App Router + 离线 pdfjs + KaTeX)"]
        CLI["packages/cli (course-notes build / status / export)"]
    end

    subgraph Core["packages/core (纯 TypeScript 逻辑库，零 UI/C++ 依赖)"]
        SHARED["@course-notes/core/shared (浏览器安全类型 / Zod Schema / CSV / 引用工具)"]
        FACADE["CourseNotesService 唯一对外门面"]
        INGEST["免费 ingest：PDF/文本解析 + 扫描/公式页分类 + 稳定切章 + DP 对齐 + 费用预估"]
        BUILD["收费 build：VLM 识图 + 单次三层笔记与题库 + 去重 + 闪卡派生"]
        ENGINE["产物即真相 JobEngine：inputHash + bootId 心跳 + 锁文件 + 跨进程取消"]
        STORE["FSStore：Windows 安全原子写入 + 可重建 JSONL 索引"]
    end

    WEB -.->|"客户端组件仅引入"| SHARED
    WEB -->|"Server / API Routes 仅调用"| FACADE
    CLI -->|"仅调用"| FACADE
    FACADE --> INGEST
    FACADE --> BUILD
    BUILD --> ENGINE
    FACADE --> STORE
    ENGINE --> STORE
```

---

## CLI 命令行工具

```bash
# 初始化内置示例课并查看课程库状态
pnpm cli status --seed-demo

# 免费预分析与费用预估（零 API 调用）
pnpm cli build --title "概率论第1章" --pdf ./slides.pdf --transcript ./lecture.srt --estimate-only

# 试跑第 1 章（加 --mock 可离线演练零费用）
pnpm cli build --title "概率论第1章" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock

# 查看任务进度 / 跨进程取消 / 断点续跑
pnpm cli status --job <jobId>
pnpm cli status --cancel <jobId>
pnpm cli build --resume <jobId>

# 导出 Anki 2.1.55+ 三列 RFC 4180 CSV
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
```

### 真实 API 端到端测试脚本

提供独立验证脚本 [scripts/e2e-real-api.mjs](./scripts/e2e-real-api.mjs)，用于填入个人 Key 验证全链路闭环：

```powershell
$env:COURSE_NOTES_LLM_API_KEY="sk-your-deepseek-key"
$env:COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1"
$env:COURSE_NOTES_LLM_MODEL="deepseek-chat"
node scripts/e2e-real-api.mjs --pdf .\slides.pdf --transcript .\lecture.srt --trial
```

---

## 常见问题 FAQ

- **Q：没有 API Key 可以先体验吗？**  
  可以。启动后内置只读示例课直接支持 PDF 跳页、KaTeX 三层笔记、按章刷题、3D 闪卡翻面与 CSV 导出；导入自己资料也可免费切章预估或勾选「离线演练」。
- **Q：遇到纯图片扫描 PDF 但没配视觉模型怎么办？**  
  系统不会崩溃，会在 PDF 查看器、章节列表和预估提示中明确标出扫描页，提示配置 VLM 后解析。
- **Q：构建中途关闭窗口、超时或断电会重复扣费吗？**  
  不会。每页 VLM 识图与每章生成产物落盘时均绑定 `inputHash`，重启或点击断点续跑自动跳过已完成单元，零重复调用。
- **Q：导出的 CSV 如何导入 Anki？为什么在 Windows 上用 Excel 直接双击会乱码？**  
  打开 Anki Desktop（2.1.55+）→「导入文件」选中 `.csv` 即可自动识别 `#separator:Comma`、`#html:true`、`#deck:` 等头部与 MathJax 公式。为兼容 Anki 头部指令，文件严格为 **UTF-8（无 BOM）**，Windows 下 Excel / WPS 直接双击会误按 GBK 解码显示乱码——请直接导入 Anki 或右键用记事本查看。

---

## v0.2 Roadmap

- **习题册 / 拼合习题页全量拆题模式**：识别讲义中的习题页与整本习题集，按题号自动切题、定位原答案与解析，突破每章 4–6 题上限
- **刷题错题闭环**：为客观题、简答题与计算题增加「会 / 不会 / 再看一遍」三键与持久化错题复习队列
- **高密度记忆卡精炼**：优化闪卡派生策略，聚焦必背公式、易错点与错题/精选题，减少机械摘要凑数卡
- **更低使用门槛**：提供免部署只读在线 Demo（Vercel）与 GitHub Actions 自动打包的 Windows 免 Node 便携版 Release
- **长教材阅读优化**：超长章自动按父章折叠聚合、扫描章支持展示页码清单与手动补录文本

---

## 致谢与开源协议

- **多模型协作**：本项目由 **Gemini**、**Claude** 与 **DeepSeek** 合力完成（架构开发、交叉审校、UI 重设计与产品诊断）。
- **英文文档**：[README_EN.md](./README_EN.md)
- **License**：MIT © [yling-code](https://github.com/yling-code) — 详见 [LICENSE](./LICENSE)。
