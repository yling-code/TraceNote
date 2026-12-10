export const SCHEMA_VERSION = '1.0' as const;
export const PROMPT_VERSION = 'v1.0' as const;
export const EXERCISE_PROMPT_VERSION = 'v0.2-ex1' as const;
export const CURRENT_CHAPTERIZER_VERSION = 2 as const;
export const DEMO_SEED_VERSION = 2 as const;
export const MANUAL_OVERRIDE_MAX_CHARS = 20_000 as const;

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
