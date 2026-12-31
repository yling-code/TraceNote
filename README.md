# 溯记 · TraceNote

[![CI](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml/badge.svg)](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml)
[![Windows Portable Release](https://github.com/yling-code/TraceNote/actions/workflows/release-portable.yml/badge.svg)](https://github.com/yling-code/TraceNote/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-155e5f.svg)](./LICENSE)

**简体中文** · [English](./README_EN.md) · [Agent 零 API 指南](./docs/AGENT_SKILL.md) · [更新日志](./CHANGELOG.md)

**PDF / 原生 PPTX 课件 / 习题册 / 答案册 + 课堂逐字稿 → 可跳页溯源的三层笔记 + 原书错题刷题库 + 3D 翻卡（纯本地运行）**

- **0 门槛开箱即用**：[**下载 Windows 免安装便携版（GitHub Releases）**](https://github.com/yling-code/TraceNote/releases)，解压双击即以独立窗口启动，内置免 API Key 高数示例课（本地随时可一键移除且重启永不复活，也可在设置页恢复），不用装任何开发环境
- **v0.7.2 体验精修与门面刷新**：预估卡片精准扣除磁盘有效 VLM 识图缓存并清晰展示 **`已缓存 X 页 · 需新扫 Y 页`**（全命中提示零视觉费用）；「构建」页新增一键 **「重切章并重建（保留识图）」**，按最新规则跳过封面/目录/参考文献重新切章同时 **100% 保留 VLM 识图缓存、错题本与个人笔记**；三栏阅读器新增 **PDF/PPTX ↔ 笔记可拖拽调宽分隔线**（双击复位、自动记忆宽度、窄屏与打印自动隐藏）
- **v0.7.1 发版后可靠性补丁**：修复 0 位图原生公式页/矢量图页误进 VLM 队列或阻塞桥接依赖的问题；区分 XML 炸弹上限与真实 ZIP CRC 损坏做单页/备注/关系局部隔离；所有 VLM 水合入口统一 `inputHash` + 图片指纹校验；课件图片目录采用可回滚双 rename 交换；多源引用短标签防碰撞消歧
- **原生 `.pptx` 课件解析 + 丝滑阅读翻页 + 多模型方案与错因快刷（v0.7.0 新增）**：纯 JS 零新增依赖解析 `.pptx` 课件（严格按演示顺序提取标题、列表、表格、Office 数学公式、内嵌图片与独立 **演讲者备注**，纯图幻灯片无需 `pdftoppm` 即可直连 VLM 识图与看图追问）；PDF / 幻灯片阅读器支持 **悬浮边缘翻页按钮、点击页码输入直达与防连跳滚轮边界翻页**；首页支持 **移除示例课、课程置顶、归档折叠与分类标签**；设置页支持保存最多 20 套 **多模型配置方案** 一键切换；刷题页支持 **专注单题键盘快刷（`Space` / `1-3` / `←→`）** 与 **5 项轻量错因标签**（不膨胀 SM-2 间隔与热力图）
- **没有 API Key 也能 0 费用跑整本书（v0.5.0 新增）**：100% 合规对接你已有的本地订阅 Agent（Antigravity / Claude Code / Codex CLI / Cursor / Windsurf / Kimi CLI 等）自动全书入库，或直接在网页端复制提示词到 ChatGPT / Gemini / Claude / DeepSeek 网页版粘贴导入，绝不碰任何非官方反代或抓包协议
- **专治大部头教材与考研习题册**：支持 200 MB+ 整本 PDF 秒开、选章构建、整本「配套答案册」按题号自动回填、原书习题与 AI 巩固题彻底分离，并支持**原书题图框选高清裁剪**直显题干下方
- **考前冲刺与知识贯通（v0.6.0 新增）**：内置 **定时模拟组卷考场**（按章/错题池/题型配比抽卷、倒计时标旗、交卷诊断一键同步错题本、空白考卷与答案卷分离打印）、**12 周学习打卡热力图 & 薄弱章诊断**、**`Ctrl+K` 全课跨章秒搜 & 全书去重公式速查手账**，以及支持 API / 零 API 桥接双模式的 **错题同考点变式强化出题**
- **完整学习与分享闭环，数据全留本机**：公式与解析附原文页码（`pdf:p2` / `ppt:p3` / `答案册·p12` / `transcript:03:46`），内置**单题多轮追问 AI 助教**、**艾宾浩斯遗忘曲线（SM-2）到期复习调度**、**`.tracenote.zip` 整课脱敏分享包一键导出/导入**，以及 3D 翻卡、Anki / Excel / Markdown 导出与考前白底打印
- **v0.6.2 内容质量与题库卫生治理**：建课切章自动跳过封面/版权/前言/目录/参考文献/索引等元信息书签与书前页（严格不误伤“绪论 / Introduction”等正文章节），出题 Prompt 禁止围绕目录与出版社元信息编水题并允许无考点页诚实返回 `questions: []`；刷题页支持一键「隐藏」废题（带撤销与「已隐藏 N 题」管理恢复），模考组卷、3D 闪卡、全局搜索、薄弱章统计、掌握度汇总与 Markdown 导出自动联动剔除隐藏题

[界面速览](#界面速览) · [快速上手](#快速上手) · [零 API 免费跑书](#没有-api-key用你的本地订阅-agent-或网页-ai-免费跑书) · [核心功能](#核心功能) · [模型与费用说明](#模型与费用说明) · [常见问题](#常见问题) · [更新日志](./CHANGELOG.md) · [开发者与命令行](#开发者与命令行)

---

## 界面速览

![溯记 TraceNote 核心闭环演示：首页 12 周打卡热力图与待复习入口 → 阅读器点击 pdf:p2 跳页 → 原书习题专注单题与数图解析 → 暗色 3D 翻卡](./docs/screenshots/demo-walkthrough.gif)

| 三栏溯源阅读器（悬浮翻页 · 可拖拽调宽分隔线 · KaTeX 公式与 `pdf:p2` 跳页） | 暗色石墨夜读台 · 内置 3D 专注翻卡与 Anki / Excel 双导出 |
| :---: | :---: |
| ![三栏溯源阅读器与公式速查](./docs/screenshots/02-reader-pdf-jump.png) | ![暗色主题 3D 闪卡专注翻面](./docs/screenshots/06b-dark-anki-studio.png) |

<details>
<summary>展开查看更多高清界面截图（12 周热力图工作台 / 错因标签与追问 AI / 亮色翻卡 / 暗色扫描补录 / 零 API 桥接与缓存预估 / 多模型方案设置）</summary>

| 课程工作台（12 周学习热力图 · SM-2 待复习 · 置顶归档 · `.zip` 课程包） | 刷题错题本（原书/AI 分离 · 专注单题 · 错因标签 · 数图解析 · 追问 AI） |
| :---: | :---: |
| ![溯记课程工作台](./docs/screenshots/01-home-demo.png) | ![按章刷题、数图结合解析与追问 AI 抽屉](./docs/screenshots/04-quiz-page.png) |

| 亮色模式 3D 翻卡（筛选 + Anki CSV / 原生 Excel `.xlsx` 导出） | 暗色石墨阅读器（`Ctrl+K` 秒搜 / 公式总表 + 扫描缺失页手动补录） |
| :---: | :---: |
| ![亮色 Anki 闪卡工作台](./docs/screenshots/05-anki-csv-preview.png) | ![暗色主题阅读器与扫描页提示](./docs/screenshots/06-dark-theme-scan-warning.png) |

| 构建与预估页（保留识图重切章 · 零 API 订阅桥接 · 已缓存 VLM 页扣除） | 设置页（多套模型配置方案 Profiles · 获取模型列表 · 测试连接 · v0.7.2 更新检查） |
| :---: | :---: |
| ![构建页保留识图重切章、零 API 桥接与已缓存识图预估](./docs/screenshots/07-import-estimate-job.png) | ![多模型方案、测试连接与版本更新设置页](./docs/screenshots/08-settings-advanced.png) |

</details>

---

## 快速上手

### 方式一：Windows 免安装便携版（零依赖 · 推荐直接下载）

无需安装 Node.js、Python 或 Poppler，4 步直接用：

1. 前往 [**GitHub Releases**](https://github.com/yling-code/TraceNote/releases) 下载最新版 `TraceNote-windows-portable-v*.zip`；
2. **完整解压**到本地较短目录（推荐如 `D:\TraceNote\`，避免 Windows 路径过长）；
3. 双击目录里的 **`启动溯记.vbs`**（或 **`启动溯记.bat`**）——后台零黑框静默启动，自动以独立应用窗口打开（也可双击 **`创建桌面快捷方式.vbs`** 在桌面生成定制图标）；
4. 首次打开可直接体验内置高数示例课；处理自己的资料时，点右上角 **「设置」** 填好 API Key 并点一下 **「测试连接」** 绿灯通过，即可去「导入」开始建课！

> - **安全退出**：在网页「设置」页底部点击 **「停止本地服务」**，或双击目录内的 **`停止溯记.bat`**。
> - **升级不丢数据**：所有课程、笔记与错题记录全部存在解压目录下的 `data/` 文件夹；以后下载新版时，只需把旧版 `data/` 文件夹复制进新版目录即可 100% 无损继承。

### 方式二：从源码安装启动（适合 macOS / Linux，或直接把仓库链接交给 AI Agent 自动装）

前置环境：`Node.js >= 22`、`pnpm`（若需解析纯图片扫描 PDF，再装 Poppler 提供 `pdftoppm`）。

```bash
git clone https://github.com/yling-code/TraceNote.git
cd TraceNote
pnpm install
pnpm build
pnpm web:start
# 浏览器打开 http://localhost:3000
```

- **Windows 无黑框启动**：装完依赖后可直接双击根目录 **`启动溯记.vbs`**（或 **`一键启动.bat`**）静默构建并启动，双击 **`创建桌面快捷方式.vbs`** 生成桌面图标，双击 **`停止溯记.bat`** 安全停服。
- **扫描页识图依赖（可选，启用 VLM 识图时需要）**：Windows 执行 `winget install oschwartz10612.Poppler`；macOS 执行 `brew install poppler`；Linux 执行 `sudo apt install poppler-utils poppler-data`。

### 方式三：Docker Compose（内置 Poppler，一键容器部署）

```bash
git clone https://github.com/yling-code/TraceNote.git
cd TraceNote
cp .env.example .env   # 可选，也可启动后在网页 /settings 填写 API Key
docker compose up -d --build
# 仅绑定本机 127.0.0.1:3000，数据持久化至 ./data
```

### 如何无损更新到最新版本（保留全部课程与错题）

在网页右上角 **「设置」→「版本与更新」** 点击 **「检查更新」**，即可一键对比 GitHub 最新版本并查看本次更新内容（平时完全离线，不点不联网）：

- **Windows 便携版**：下载新版 `TraceNote-windows-portable-v*.zip` 解压到新目录，把旧目录下的 **`data/`** 文件夹整体复制进去即可 100% 继承全部课程、错题与模型配置；
- **源码 / AI Agent 版**：Windows 直接双击仓库根目录 **`更新溯记.bat`**（自动停服 → 拉取最新代码 → 安装依赖重编 → 静默重启，绝不碰 `data/`）；macOS / Linux 或交给 AI Agent 执行：
  ```bash
  git pull --ff-only && pnpm install && pnpm build
  ```
- **Docker 版**：
  ```bash
  git pull --ff-only && docker compose up -d --build
  ```

---

## 没有 API Key？用你的本地订阅 Agent 或网页 AI 免费跑书

如果你没有购买 OpenAI 兼容 API Key，但已经订阅了任意本地 Coding Agent 或网页版 AI，**溯记 v0.5.0 起提供 100% 合规的零 API 桥接生态**（绝不触碰任何非官方反代或抓包协议），产物与官方 API 跑出的结构 100% 一致，且日后配置付费 API 续跑也能自动复用已有章节零重复扣费。

### 路径一：整本书自动入库 — 交给你的本地订阅 Agent（强烈推荐）

适用于 **Antigravity / Claude Code / Codex CLI / Cursor / Windsurf / Kimi CLI** 等任意能读写本地文件与终端的订阅 Agent：

1. 在网页端免费上传 PDF / 逐字稿建课（无需配 Key），进入课程 **「构建」Tab**；
2. 展开 **「零 API 订阅模式」** 面板，点击 **「复制给 Agent 的整书指令」**，或直接对你的 Agent 说：
   > 请阅读仓库中的 `docs/AGENT_SKILL.md`，用你当前订阅模型帮我免费完成课程 `<courseId>`（或把 `/path/to/book.pdf` 导入后）的全部章节解析、答案册回填与收尾。
3. Agent 会全自动执行标准 CLI 闭环：
   `pnpm cli ingest`（免费离线切章）→ `bridge list --json`（按依赖拉取待办，超长章自动分片）→ `bridge export --render-png`（导出提示词与扫描页 PNG 供多模态看图）→ `bridge import --snapshot <hash>`（强校验 + 事务回滚落盘）→ `bridge finalize`（扫描习题重分类 + 答案册离线回填 + 重建 Anki 闪卡）。

完整命令契约、JSON 字段约束、分片与自纠规则见 **[`docs/AGENT_SKILL.md`](./docs/AGENT_SKILL.md)**。

### 路径二：单章 / 单题零配置 — 配合网页版 AI 复制粘贴

适用于只用网页版 **ChatGPT / Gemini / Claude / DeepSeek** 的用户（免安装任何命令行工具，Windows 便携版直接可用）：

- **单章 / 单批生成**：在课程 **「构建」Tab** 打开 **「用网页 AI 手动生成（单章 / 习题批次）」** 弹窗 → 一键复制完整提示词与允许引用编号 → 粘贴到网页版 AI → 把返回的 JSON 粘贴回来点击导入，内置 `<think>` 剥离、LaTeX 反斜杠修复与字段级校验，导入完成立即可在阅读器与刷题页查看；
- **单题求解 / 补画解析图 / 同考点变式题**：在刷题页任意题卡片上点击 **「网页 AI」** 或 **「桥接变式」**，可自由切换 **「求解答案」**（自动保护已有官方/手改答案不被误覆盖）、**「仅补画解析图」**（仅追加 SVG / Mermaid 示意图，不动原答案一字）或 **「同考点变式题」**（`question_variant:<questionId>`，免费生成更换数值与问法的巩固变式）。

---

## 核心功能

1. **三层可溯源讲义笔记 + 原生 `.pptx` 课件与丝滑阅读翻页（v0.7.0 升级）**
   - 导入 PDF 讲义（含 200 MB+ 整本大教材）、**原生 `.pptx` 课件**（纯 JS 零新增依赖提取幻灯片正文、列表、表格、Office 数学公式、内嵌图片与独立 **演讲者备注**；纯图幻灯片无需 `pdftoppm` 即可直连 VLM 识图，老版 `.ppt` 给出明确另存提示）和/或课堂逐字稿（`.txt` / `.srt` / `.vtt`），自动按书签或分节切章，生成离线 KaTeX 渲染的三层笔记；
   - 每条公式、要点与易错点都带原页/时间戳徽章（如 `pdf:p2`、`ppt:p3`、`transcript:03:46`），点击即在左侧原文区精准跳页定位并高亮；阅读器同步支持 **悬浮边缘翻页按钮**、**点击页码输入直达** 与 **防连跳滚轮边界翻页**。
2. **工作台治理（移除示例课 / 置顶归档 / 分类）+ 多套模型配置方案一键切换（v0.7.0 新增）**
   - 首页支持 **一键移除内置示例课**（本地重启永不复活，随时可在设置页一键恢复），支持课程 **置顶**、**归档折叠**（默认收起在「显示已归档」内）与 **自定义分类标签**；
   - 设置页支持保存最多 20 套 **模型配置方案（Profiles）**（如主力 DeepSeek + 备用 OpenAI/Gemini），一键无损切换且每套方案密钥严格脱敏与同域名隔离防外泄。
3. **习题册全量无损拆题 + 整本「配套答案册」自动回填**
   - 支持自动识别或手动指定习题页区间，突破普通工具每章只出几道题的限制，全量提取原书每一道真题/习题（支持「仅拆原题」极速建库，绝不让 AI 瞎编错答案）；
   - 上传独立的 **「配套答案册」PDF / PPTX**（整本/分章、文字版/扫描版均可），自动跨页拼接长解析并按题号精准回填覆盖，附上 **`答案册·pN` / `ppt:答案册·pN`** 原页跳页引用，**且已有课程后补上传答案册零重跑旧章**。
4. **「原书习题 / AI 巩固题」分离 + 专注单题键盘快刷与错因标签 + 原书题图裁剪（v0.7.0 升级）**
   - 刷题页顶部一键切换 **`全部题目 / 原书习题 / AI 巩固题`** 与 **`列表 / 专注单题`** 视图：专注单题模式支持 `Space` 翻答案、`1 / 2 / 3` 速标掌握度、`← / →` 切题（自动屏蔽输入框与追问抽屉）；标记「不会 / 再看一遍」后可一键打上 **5 项轻量错因标签**（`概念不清` / `公式记错` / `计算粗心` / `不会画图` / `思路卡壳`）并按错因筛选，且单改错因绝不膨胀 SM-2 复习间隔与打卡热力图；
   - **默认收起防剧透 + 原书题图高清裁剪**：卡片内可一键展开高清原书页图/幻灯片原图并全屏放大，PDF 支持 **「框选裁为题图」** 裁出干净的电路图/信号流图/几何插图固定展示在题干下方（核对答案前即可看图做题，单题最多 4 张）；
   - **全学科数图结合解析**：解析按需生成 Mermaid（流程、状态机、树图、时序）或纯几何 SVG 示意图，并支持对任意题目点 **「补画解析图」**（保留原官方/手改答案不动，仅补画本题专属示意图）。
5. **单题「追问 AI 助教」+ 按需看原图求解 + 原地订正 & `Ctrl+V` 贴图**
   - 每道题答案区内置 **「追问 AI」** 多轮答疑抽屉：自动带入本题题干、当前生效解析与精准原书引用页文本，支持勾选 **「附带原书页图」** 走视觉模型看图答疑（PDF 与 PPTX 均支持，视觉模型不可用时自动降级纯文本），解答可一键 **「存入本题笔记」**；
   - 遇到没有答案册的真题或带图难题，在卡片上直接点 **「AI 求解 / 看原图求解」**；发现错漏或想写自己的解题套路，点击 **「编辑答案」** 即可原地修改并直接 **`Ctrl+V` 粘贴截图/拍照**，永久保护不被后续重跑或回填覆盖。
6. **艾宾浩斯遗忘曲线（SM-2）间隔重复调度 + 首页一键直达复习**
   - 刷题标记自动按 SM-2 算法计算下次复习时间（`1 天 → 3 天 → 动态递增至 180 天`），内置到期门槛与防连点膨胀保护；
   - 工作台首页课程卡片直接展示 **「当前待复习 N 题 · 一键直达 →」** 徽标，刷题页内置 **「当前已到期」** 按逾期紧急度排序筛选；100% 无损兼容旧版 `mastery.jsonl`。
7. **整课分享包（`.tracenote.zip`）一键脱敏导出 / 免 Key 秒级导入**
   - 课程顶栏支持一键导出 `.tracenote.zip` 分享包（可自由勾选是否包含原书 PDF/PPTX、个人笔记/裁剪题图与刷题记录；默认仅分享干净讲义笔记、课件插图与题库，**严禁且绝不打包 API Key 与本机配置**）；
   - 同学拿到 `.tracenote.zip` 后，在首页或导入页拖入即可免 API Key 秒级还原完整三层笔记、LaTeX 公式、题库与 3D 闪卡，每次导入自动分配独立课程 ID 绝不覆盖已有课程。
8. **选章构建 + 增量追加 + 断点续跑零重复扣费**
   - 导入整本几百页大书后，可勾选任意单章或某一份 PDF / PPTX 先构建；随时可往已有课程追加新讲义、课件、习题册或答案册，已完成章节和扫描页自动跳过复用；中途暂停或断网后点击「继续构建」无损接续。
9. **定时模拟组卷考场 + 12 周打卡热力图与薄弱章诊断（v0.6.0 新增）**
   - 课程内 **「模考」Tab** 支持按章节多选、题源（全部 / 原书习题 / AI 巩固题）、题池（错题/待复习 / 今日到期 / 未练习）或题型配比一键抽卷；提供倒计时、标旗存疑与题号答题卡，交卷后客观题自动初判、主观题逐题确认自评并可一键同步回错题本与 SM-2 复习计划，同时支持导出/打印纯空白考卷与答案解析卷；
   - 首页顶部展示 **近 12 周（84 天）学习打卡热力图** 与连续打卡统计；课程模考页内置 **TOP 薄弱章诊断**（按错题与模考表现排序，一键直达专刷错题或联合组卷）。
10. **`Ctrl+K` 全课秒搜 + 全书公式速查手账 + 错题同考点变式强化（v0.6.0 新增）**
   - 课程内按 **`Ctrl+K` / `Cmd+K`** 跨全书秒搜公式、核心概念与推导、易错点与习题（含答案解析与个人笔记），一键直达对应阅读器/刷题卡片或 PDF / PPTX 物理原页；顶栏 **「公式总表」** 自动聚合去重全书公式并支持导出 Markdown 或 A4 白底打印；
   - 刷题页任意原题支持点击 **「生成变式题」**（或零 API **「桥接变式」**），保留相同核心考点并更换数值/条件生成 1–3 道同考点变式强化题（带 `原题变式` 溯源徽标，自动刷新闪卡）。
11. **高信号 3D 翻卡 + 多格式导出与考前白底打印**
   - 内置键盘友好 3D 翻卡工作台（聚焦公式、易错点与错题，告别凑数废卡）；
   - 支持导出 **Anki 2.1.55+ 专用 CSV**、**带列宽/换行/表头冻结的原生 Excel (`.xlsx`)**、**笔记与错题本 Markdown**（适配 Obsidian / Notion），以及 **一键考前白底打印 / 另存 PDF**。

---

## 模型与费用说明

在网页右上角 **「设置」** 页面填写 API Key（仅保存在本地 `data/config.json`，不会上传任何第三方服务器），填完后点击 **「测试连接」** 即可 2 秒验证配置是否正确；也可点击模型标识旁的 **「获取列表」** 一键拉取接口可用模型列表（支持搜索过滤、点击填入与 `Esc` 关闭；出于安全考虑，修改 Base URL 后需重新输入明文 API Key，绝不把已存 Key 发往新地址），不支持 `/models` 的服务商可直接手动填写；**没有 API Key 也可直接用零 API 订阅桥接**：

| 方案 | 适合谁 | 配置方法 | 费用参考 |
| :--- | :--- | :--- | :--- |
| **零 API 订阅桥接（v0.5.0 · 免费）** | 已有 **本地 Coding Agent**（Antigravity / Claude Code / Codex / Cursor 等）或 **网页版 AI**（ChatGPT / Gemini / Claude / DeepSeek） | 无需配任何 Key：交给本地 Agent 按 [`docs/AGENT_SKILL.md`](./docs/AGENT_SKILL.md) 跑全书，或在网页「构建/刷题」页复制粘贴单章/单题 | **¥0（零 API 费用）** |
| **仅文本模型（最省钱）** | 资料为**可复制文字的 PDF** 或逐字稿 | 文本模型选 DeepSeek / 任意 OpenAI 兼容接口并填 Key；视觉模型留空 | 整本 200 页文字教材约 **¥0.5 ～ ¥2** |
| **文本 + 视觉模型（推荐）** | 资料含**纯图片扫描 PDF / 复杂公式** | 文本模型填 DeepSeek 等；视觉模型选「独立视觉模型」并填阿里云 Qwen-VL / Gemini 等 | 扫描识图约 **¥0.015 / 页**（450 页扫描书约 **¥6 ～ ¥7**，识图后永久缓存不重复扣费） |
| **单一多模态模型** | 只有一个支持看图的模型 Key | 文本模型填好后，视觉模型选「复用当前模型」 | 按对应服务商计费 |

> **扫描页无视觉模型也能救**：不配视觉模型时，阅读器会列出全部扫描缺失页，点击页码对照原页粘贴文字即可单章重建。

---

## 常见问题

**Q：没有安装 Node.js、也没有 API Key 可以用吗？**
完全可以。下载 Windows 免安装便携包解压双击 `启动溯记.vbs` 即可直接体验内置高数示例课；处理自己的教材时，也可以零 API Key 使用课程内的「零 API 订阅模式」弹窗配合网页版 ChatGPT / Gemini / Claude / DeepSeek 免费跑章或补图，或者在源码目录里把整本书交给你的本地订阅 Agent 自动跑完（详见 [`docs/AGENT_SKILL.md`](./docs/AGENT_SKILL.md)）。

**Q：用零 API 桥接跑完一部分章节后，以后再配付费 API Key 会重新扣费覆盖吗？**
不会。桥接导入产物与官方 API 流水线共用统一规范缓存标识，日后填写真实 LLM / VLM Key 点击继续构建时会自动识别并跳过已完成章节与扫描页，绝不重复扣费、绝不覆盖已导入笔记和手改答案。

**Q：我有单独的《答案解析 PDF》，怎么导入？会把之前跑好的章节重跑扣费吗？**
不会。进入课程 →「构建」Tab → 点击「+ 追加资料」，把整本或分章答案 PDF 的模式选为 **「配套答案册」** 上传，再点「执行答案回填」即可。已完成的所有讲义和原题 0 重跑，只解析答案册并按题号回填覆盖。

**Q：怎么只刷原书里的习题，不混进 AI 自己生成的练习题？**
在刷题页顶部直接点 **「原书习题」** 切换按钮即可，错题本、筛选、打印和导出 Markdown 都会同步只针对原书习题生效。

**Q：遇到 200 MB 以上的整本扫描教材，需要自己提前拆章吗？**
不需要。软件支持大文件流式上传与阅读器按页分片加载；导入整本书后，在「构建」Tab 展开章节勾选列表，先勾当前要复习的那一章构建即可。

**Q：把 `.tracenote.zip` 课程分享包发给同学会泄露我的 API Key 或个人笔记吗？**
绝对不会。导出逻辑严格采用白名单机制，永不读取 `data/config.json`、`.env`、`jobs/` 或任何 API Key；且个人笔记/手改覆盖与个人刷题记录**默认均不勾选**，只有你主动勾选备份时才会打入包内。

**Q：导出 Anki (CSV) 和导出 Excel (`.xlsx`) 有什么区别？**
- **Anki (CSV)**：UTF-8 无 BOM 格式，自带 Anki 2.1.55+ 指令头与 MathJax 公式，直接导入 Anki Desktop；
- **Excel (`.xlsx`)**：原生工作簿，预置列宽、自动换行、冻结表头，Windows Excel / WPS 双击即可清爽阅读。

---

## 开发者与命令行

<details>
<summary>展开查看：系统架构 / 只读演示部署 / CLI 命令行 / 端到端测试脚本</summary>

### 系统架构

Monorepo 三层解耦：`packages/core`（解析/切章/任务引擎/答案回填/导出/存储）、`packages/web`（Next.js App Router 薄封装界面）、`packages/cli`（命令行入口）。零原生 C++ 依赖，完整架构演进决策见 [DECISIONS.md](./DECISIONS.md)。

### 公共只读演示模式

部署公共只读体验站时设置环境变量 `COURSE_NOTES_READONLY_DEMO=1`（全部写接口返回 `403 READONLY_DEMO`，刷题标记自动降级至浏览器 `localStorage`）。

### CLI 常用命令

```bash
# 零 API 订阅桥接全流程（完整规范见 docs/AGENT_SKILL.md）
pnpm cli -- ingest --title "高等数学上册" --pdf ./lecture.pdf --content-mode auto --json
pnpm cli -- bridge list --course <courseId> --json
pnpm cli -- bridge export --course <courseId> --task lecture_chapter:ch_01 --render-png --out ./tmp-task.json --json
pnpm cli -- bridge import --course <courseId> --task lecture_chapter:ch_01 --file ./tmp-result.json --snapshot <snapshotHash> --json
pnpm cli -- bridge finalize --course <courseId> --json

# 种子示例课与状态查询
pnpm cli status --seed-demo
pnpm cli status crs_demo_calculus

# 免费切章预估（支持习题模式与页码区间）
pnpm cli build --title "高数习题册" --pdf ./workbook.pdf --content-mode exercise --exercise-pages "5-20" --estimate-only

# 试跑首章（支持 --pdf 与原生 --pptx，加 --mock 离线零费用演练）
pnpm cli build --title "概率论第1章" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock
pnpm cli build --title "信号与系统课件" --pptx ./lecture-deck.pptx --mock

# 往已有课程追加 PDF（老章零重跑）
pnpm cli build --course <courseId> --pdf ./ch2-exercises.pdf --content-mode exercise --mock

# 按章「再来一组」扩题 / 标记掌握状态 / 手动补录扫描页
pnpm cli questions --course <courseId> --chapter ch_01 --count 5 --mock
pnpm cli mastery --course <courseId> --set <questionId>:wrong
pnpm cli manual-page --course <courseId> --source <sourceId> --page 6 --text "罗尔定理证明..." --regenerate --mock

# 导出 Anki CSV / 原生 Excel (.xlsx)
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
pnpm cli export --course crs_demo_calculus --format excel-xlsx --only-needs-review --out ./demo-mistakes.xlsx
```

### 真实 API 端到端验证脚本

```powershell
$env:COURSE_NOTES_LLM_API_KEY="sk-your-deepseek-key"
$env:COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1"
$env:COURSE_NOTES_LLM_MODEL="deepseek-chat"
node scripts/e2e-real-api.mjs --pdf .\slides.pdf --transcript .\lecture.srt --trial
```

</details>

---

## 致谢与开源协议

- **多模型协作**：本项目由 **Gemini**、**Claude** 与 **DeepSeek** 合力完成（架构开发、交叉审校、UI 重设计与产品演进）。
- **更新日志**：完整版本历史见 [CHANGELOG.md](./CHANGELOG.md)；英文文档见 [README_EN.md](./README_EN.md)。
- **License**：MIT © [yling-code](https://github.com/yling-code) — 详见 [LICENSE](./LICENSE)。
