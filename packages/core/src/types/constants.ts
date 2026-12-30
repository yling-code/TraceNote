export const APP_VERSION = '0.7.1' as const;
export const TRACENOTE_REPO = 'yling-code/TraceNote' as const;
export const TRACENOTE_RELEASES_URL = 'https://github.com/yling-code/TraceNote/releases' as const;
export const SCHEMA_VERSION = '1.0' as const;
export const PROMPT_VERSION = 'v1.0' as const;
export const EXERCISE_PROMPT_VERSION = 'v0.2-ex1' as const;
export const VLM_OCR_PROMPT_VERSION = 'v2-strict-ocr' as const;
export const CURRENT_CHAPTERIZER_VERSION = 2 as const;
export const DEMO_SEED_VERSION = 2 as const;
export const MANUAL_OVERRIDE_MAX_CHARS = 20_000 as const;

export const VLM_OCR_DEFAULT_PROMPT =
  '请以纯 OCR 转录模式精确识别本页实际存在的印刷或手写文字与数学公式，公式使用标准 LaTeX（$...$ / $$...$$），按原排版顺序输出纯文本。严格遵守三禁一标：1) 严禁解答题目；2) 严禁推导或补全原页未写出的步骤；3) 严禁编造或补写空白答案；4) 留白、答题区与空白横线一律输出 ____；若含信号流图、方框图、电路图、坐标系等插图，仅标注 [插图：图名]，绝不编造图外结论。';

export const VLM_OCR_EXERCISE_PROMPT =
  '本页为习题/练习页，请以严格 OCR 转录模式逐字识别本页已印刷或手写的题号、题干、选项、公式与原页已有答案（公式用标准 LaTeX $...$ / $$...$$）。严禁求解题目、严禁补全空白答题区、严禁编造原页不存在的解答步骤！空白横线与留白一律输出 ____，插图仅标注 [插图：图名]。';

export const VLM_OCR_ANSWER_KEY_PROMPT =
  '本页为课程配套参考答案与解析页，请以严格逐字 OCR 转录模式精确识别本页所有章节标题、题号、答案文字、完整推导步骤与数学公式（公式用标准 LaTeX $...$ / $$...$$），按原排版顺序输出纯文本。严禁遗漏题号与跨页承接段落，严禁自行编造原页不存在的解答；插图仅标注 [插图：图名]。';

export const DIAGRAM_PROMPT_GUIDANCE =
  '数图结合规则：仅当示意图明显比纯文字更易懂时输出可选字段 diagram:{kind:"mermaid"|"svg",code,caption?}（流程/状态/树/图/时序/推导链用 mermaid；几何/数轴区间/坐标趋势/受力或供需曲线用简洁安全的纯几何 svg，禁止 script/foreignObject/外链）；无必要时省略 diagram，严禁输出 ASCII 字符画。';

export const SCAN_PAGE_WARNING_TEXT = '该页为扫描页，配置视觉模型（VLM）后可解析';
export const FORMULA_DENSE_WARNING_TEXT =
  '该页公式/图表密集，当前仅使用文本层解析，配置视觉模型（VLM）可提升准确度';
export const PDFTOPPM_MISSING_HINT =
  '未检测到 poppler-utils（pdftoppm）。请安装后重试：Windows `winget install oschwartz10612.Poppler` / `scoop install poppler`；macOS `brew install poppler`；Linux `sudo apt install poppler-utils poppler-data`；或使用 Docker 部署。清空 VLM 配置可自动降级纯文本模式。';

export const ALIGNMENT_THRESHOLDS = {
  minScore: 0.22,
  minMatchedKeywords: 2,
  noveltyMaxPdfOverlap: 0.55,
} as const;

export const CHAPTER_LIMITS = {
  maxChapterChars: 24_000,
  minChapterChars: 120,
  targetPdfPagesPerChunk: 4,
  targetPptxSlidesPerChunk: 7,
  targetExerciseChapterPages: 10,
  defaultExerciseBatchPages: 2,
  maxExerciseBatchPages: 4,
  longChapterCharThreshold: 8_000,
  shortChapterQuestionRange: { min: 4, max: 6 },
  longChapterQuestionRange: { min: 8, max: 10 },
  targetTranscriptChars: 2_600,
  maxTranscriptChars: 5_200,
} as const;

export const DEMO_COURSE_ID = 'crs_demo_calculus';

export const LEGACY_PPT_ERROR_MESSAGE =
  '暂不支持 2003 老版 .ppt 二进制格式，请在 WPS / PowerPoint 中另存为 .pptx 或 .pdf 后导入';

export const PROVIDER_PRESETS = {
  deepseek: {
    preset: 'deepseek' as const,
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    supportsVision: false,
    jsonMode: 'json_object' as const,
    maxOutputTokens: 6144,
    pricing: {
      inputPerMTok: 2.0,
      outputPerMTok: 8.0,
      imagePerPage: 0,
      currency: 'CNY' as const,
      charsPerToken: 1.6,
    },
  },
  qwen: {
    preset: 'qwen' as const,
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    supportsVision: true,
    jsonMode: 'json_object' as const,
    maxOutputTokens: 6144,
    pricing: {
      inputPerMTok: 3.0,
      outputPerMTok: 9.0,
      imagePerPage: 0.015,
      currency: 'CNY' as const,
      charsPerToken: 1.6,
    },
  },
  gemini: {
    preset: 'gemini' as const,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    supportsVision: true,
    jsonMode: 'json_object' as const,
    maxOutputTokens: 6144,
    pricing: {
      inputPerMTok: 0.15,
      outputPerMTok: 0.6,
      imagePerPage: 0.001,
      currency: 'USD' as const,
      charsPerToken: 1.6,
    },
  },
  openai: {
    preset: 'openai' as const,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    supportsVision: true,
    jsonMode: 'json_object' as const,
    maxOutputTokens: 6144,
    pricing: {
      inputPerMTok: 0.15,
      outputPerMTok: 0.6,
      imagePerPage: 0.0025,
      currency: 'USD' as const,
      charsPerToken: 1.6,
    },
  },
} as const;
