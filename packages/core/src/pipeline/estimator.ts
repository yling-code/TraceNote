import {
  CHAPTER_LIMITS,
  FORMULA_DENSE_WARNING_TEXT,
  PROVIDER_PRESETS,
  SCAN_PAGE_WARNING_TEXT,
} from '../types/constants.js';
import type { AppConfig, Chapter, CostEstimate, Course } from '../types/schemas.js';
import { resolveEffectiveLlm, resolveEffectiveVlm } from '../storage/config-store.js';
import { isCoursewareSourceKind } from '../utils/chapter-groups.js';

export interface EstimateOptions {
  trialMaxChapters?: number;
  trialMaxPages?: number;
  exerciseBatchSize?: number;
  /** Valid cached VLM pages keyed as `${sourceId}:${page}` to deduct from pending VLM scans & cost. */
  cachedVlmPageKeys?: Set<string>;
}

const USD_TO_CNY_REF = 7.2;

export function selectTrialChapters(
  chapters: Chapter[],
  opts?: { maxChapters?: number; maxPages?: number },
): Chapter[] {
  if (!chapters.length) return [];
  if (opts?.maxPages && opts.maxPages > 0) {
    const picked = chapters.filter(
      (c) => c.pageStart === undefined || c.pageStart <= opts.maxPages!,
    );
    return picked.length ? picked : [chapters[0]!];
  }
  return chapters.slice(0, Math.max(1, opts?.maxChapters ?? 1));
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;

function chapterBatchCount(ch: Chapter, batchSize: number): number {
  if (ch.kind !== 'exercise') return 1;
  const pages =
    ch.pageStart && ch.pageEnd
      ? ch.pageEnd - ch.pageStart + 1
      : Math.max(1, ch.pdfSegmentIds.length);
  return Math.max(1, Math.ceil(pages / batchSize));
}

function estimateChapterTokens(
  chs: Chapter[],
  charsPerToken: number,
  batchSize: number,
): {
  inputTokens: number;
  outputTokens: number;
  exerciseChapters: number;
  exerciseBatches: number;
} {
  let inputTokens = 0;
  let outputTokens = 0;
  let exerciseChapters = 0;
  let exerciseBatches = 0;

  for (const ch of chs) {
    if (ch.kind === 'exercise') {
      exerciseChapters++;
      const batches = chapterBatchCount(ch, batchSize);
      exerciseBatches += batches;
      // Include cross-page lookahead overlap + 1.15x retry headroom
      inputTokens += Math.ceil((ch.charCount / charsPerToken + batches * 1050) * 1.15);
      outputTokens += Math.ceil(batches * 2800 * 1.15);
    } else {
      inputTokens += Math.ceil(ch.charCount / charsPerToken) + 950;
      outputTokens += ch.charCount >= CHAPTER_LIMITS.longChapterCharThreshold ? 3200 : 2400;
    }
  }
  return { inputTokens, outputTokens, exerciseChapters, exerciseBatches };
}

export function estimateCourseCost(
  course: Course,
  chapters: Chapter[],
  config: AppConfig,
  opts?: EstimateOptions,
): CostEstimate {
  const llm = resolveEffectiveLlm(config);
  const vlm = resolveEffectiveVlm(config);
  const hasVlm = vlm !== null;
  const pricing = llm?.pricing ?? PROVIDER_PRESETS.deepseek.pricing;
  const batchSize = Math.min(
    CHAPTER_LIMITS.maxExerciseBatchPages,
    Math.max(1, Math.round(opts?.exerciseBatchSize ?? CHAPTER_LIMITS.defaultExerciseBatchPages)),
  );
  const rawImgPrice = vlm?.pricing.imagePerPage ?? pricing.imagePerPage;
  const vlmCurrency = vlm?.pricing.currency ?? pricing.currency;
  const currencyMismatch = hasVlm && vlmCurrency !== pricing.currency;
  const imgPriceInLlmCurrency = !currencyMismatch
    ? rawImgPrice
    : vlmCurrency === 'USD' && pricing.currency === 'CNY'
      ? rawImgPrice * USD_TO_CNY_REF
      : rawImgPrice / USD_TO_CNY_REF;

  let totalPdfPages = 0;
  let textPdfPages = 0;
  let detectedScanPages = 0;
  let detectedFormulaPages = 0;
  let cachedScanPages = 0;
  let cachedFormulaPages = 0;
  const cachedVlmPageKeys = opts?.cachedVlmPageKeys;
  for (const src of course.sources) {
    if (!isCoursewareSourceKind(src.kind) || !src.pages) continue;
    totalPdfPages += src.pages.length;
    for (const p of src.pages) {
      if (p.ocrStatus === 'manual_override' || p.manualOverride) {
        textPdfPages++;
      } else if (p.kind === 'scanned') {
        detectedScanPages++;
        if (cachedVlmPageKeys?.has(`${src.id}:${p.page}`)) {
          cachedScanPages++;
        }
      } else if (p.kind === 'formula_dense') {
        detectedFormulaPages++;
        if (cachedVlmPageKeys?.has(`${src.id}:${p.page}`)) {
          cachedFormulaPages++;
        }
      } else {
        textPdfPages++;
      }
    }
  }

  const cachedVlmPages = cachedScanPages + cachedFormulaPages;
  const uncachedScanPages = Math.max(0, detectedScanPages - cachedScanPages);
  const uncachedFormulaPages = Math.max(0, detectedFormulaPages - cachedFormulaPages);
  const totalDetectedVlmPages = detectedScanPages + detectedFormulaPages;
  const vlmPagesToProcess = hasVlm ? Math.max(0, totalDetectedVlmPages - cachedVlmPages) : 0;
  const totalChars = course.sources.reduce((a, s) => a + s.charCount, 0);
  const estimatedChapters = Math.max(1, chapters.length);

  const fullTok = chapters.length
    ? estimateChapterTokens(chapters, pricing.charsPerToken, batchSize)
    : {
        inputTokens: Math.ceil(totalChars / pricing.charsPerToken) + 950,
        outputTokens: 2400,
        exerciseChapters: 0,
        exerciseBatches: 0,
      };
  const estimatedInputTokens = fullTok.inputTokens;
  const estimatedOutputTokens = fullTok.outputTokens;
  const estimatedCost = round4(
    (estimatedInputTokens / 1e6) * pricing.inputPerMTok +
      (estimatedOutputTokens / 1e6) * pricing.outputPerMTok +
      vlmPagesToProcess * imgPriceInLlmCurrency,
  );

  const trialChs = selectTrialChapters(chapters, {
    maxChapters: opts?.trialMaxChapters ?? 1,
    maxPages: opts?.trialMaxPages,
  });
  const trialPages = trialChs.reduce(
    (a, c) => a + (c.pageStart && c.pageEnd ? c.pageEnd - c.pageStart + 1 : 0),
    0,
  );
  const trialVlmPages = hasVlm
    ? trialChs.reduce((a, c) => {
        const src = course.sources.find((s) => s.id === c.pdfSourceId);
        return !src?.pages || !c.pageStart || !c.pageEnd
          ? a
          : a +
              src.pages.filter(
                (p) =>
                  p.page >= c.pageStart! &&
                  p.page <= c.pageEnd! &&
                  p.kind !== 'text' &&
                  p.ocrStatus !== 'manual_override' &&
                  !p.manualOverride &&
                  !cachedVlmPageKeys?.has(`${src.id}:${p.page}`),
              ).length;
      }, 0)
    : 0;
  const trialTok = estimateChapterTokens(trialChs, pricing.charsPerToken, batchSize);
  const trialCost = round4(
    (trialTok.inputTokens / 1e6) * pricing.inputPerMTok +
      (trialTok.outputTokens / 1e6) * pricing.outputPerMTok +
      trialVlmPages * imgPriceInLlmCurrency,
  );

  const warnings: string[] = [];
  if (!hasVlm && uncachedScanPages > 0) {
    warnings.push(
      `检测到 ${uncachedScanPages} 页扫描页，当前为纯文本模式：${SCAN_PAGE_WARNING_TEXT}`,
    );
  }
  if (!hasVlm && uncachedFormulaPages > 0) {
    warnings.push(
      `检测到 ${uncachedFormulaPages} 页公式/图表密集页：${FORMULA_DENSE_WARNING_TEXT}`,
    );
  }
  if (fullTok.exerciseChapters > 0) {
    warnings.push(
      `检测到 ${fullTok.exerciseChapters} 个习题拆解章（预计分 ${fullTok.exerciseBatches} 批、每批 ${batchSize} 页无损提取原题，费用估算已含批处理与重试余量）。`,
    );
  }
  if (currencyMismatch) {
    warnings.push(
      `文本 LLM（${pricing.currency}）与 VLM（${vlmCurrency}）计价币种不同，预估已按 1 USD ≈ ${USD_TO_CNY_REF} CNY 折算为 ${pricing.currency}。`,
    );
  }
  if (!llm) warnings.push('尚未配置文本 LLM API Key（可使用内置示例课或 --mock 离线试跑）。');

  return {
    totalPdfPages,
    textPdfPages,
    detectedScanPages,
    detectedFormulaPages,
    vlmPagesToProcess,
    ...(cachedVlmPageKeys !== undefined ? { cachedVlmPages } : {}),
    totalChars,
    estimatedChapters,
    exerciseChapters: fullTok.exerciseChapters,
    estimatedExerciseBatches: fullTok.exerciseBatches,
    estimatedInputTokens,
    estimatedOutputTokens,
    currency: pricing.currency,
    estimatedCost,
    pricingAssumption: `按 ${llm?.model ?? 'DeepSeek 参考定价'}（输入 ${pricing.inputPerMTok}/输出 ${pricing.outputPerMTok} ${pricing.currency}/1M tokens，约 ${pricing.charsPerToken} 字符/token${hasVlm ? `，VLM 约 ${rawImgPrice} ${vlmCurrency}/页${currencyMismatch ? ` ≈ ${round4(imgPriceInLlmCurrency)} ${pricing.currency}/页` : ''}` : ''}）粗略估算`,
    trialScope: {
      chapters: trialChs.length,
      pages: trialPages,
      vlmPages: trialVlmPages,
      estimatedCost: trialCost,
    },
    mode: hasVlm ? 'multimodal' : 'text_only',
    warnings,
  };
}
