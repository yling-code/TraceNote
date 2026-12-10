import {
  FORMULA_DENSE_WARNING_TEXT,
  PROVIDER_PRESETS,
  SCAN_PAGE_WARNING_TEXT,
} from '../types/constants.js';
import type { AppConfig, Chapter, CostEstimate, Course } from '../types/schemas.js';
import { resolveEffectiveLlm, resolveEffectiveVlm } from '../storage/config-store.js';

export interface EstimateOptions {
  trialMaxChapters?: number;
  trialMaxPages?: number;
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
  for (const src of course.sources) {
    if (src.kind !== 'pdf' || !src.pages) continue;
    totalPdfPages += src.pages.length;
    for (const p of src.pages) {
      if (p.kind === 'scanned') detectedScanPages++;
      else if (p.kind === 'formula_dense') detectedFormulaPages++;
      else textPdfPages++;
    }
  }

  const vlmPagesToProcess = hasVlm ? detectedScanPages + detectedFormulaPages : 0;
  const totalChars = course.sources.reduce((a, s) => a + s.charCount, 0);
  const estimatedChapters = Math.max(1, chapters.length);
  const estimatedInputTokens =
    Math.ceil(totalChars / pricing.charsPerToken) + estimatedChapters * 950;
  const estimatedOutputTokens = estimatedChapters * 2400;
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
                (p) => p.page >= c.pageStart! && p.page <= c.pageEnd! && p.kind !== 'text',
              ).length;
      }, 0)
    : 0;
  const trialIn =
    Math.ceil(trialChs.reduce((a, c) => a + c.charCount, 0) / pricing.charsPerToken) +
    trialChs.length * 950;
  const trialCost = round4(
    (trialIn / 1e6) * pricing.inputPerMTok +
      ((trialChs.length * 2400) / 1e6) * pricing.outputPerMTok +
      trialVlmPages * imgPriceInLlmCurrency,
  );

  const warnings: string[] = [];
  if (!hasVlm && detectedScanPages > 0) {
    warnings.push(
      `检测到 ${detectedScanPages} 页扫描页，当前为纯文本模式：${SCAN_PAGE_WARNING_TEXT}`,
    );
  }
  if (!hasVlm && detectedFormulaPages > 0) {
    warnings.push(
      `检测到 ${detectedFormulaPages} 页公式/图表密集页：${FORMULA_DENSE_WARNING_TEXT}`,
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
    totalChars,
    estimatedChapters,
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
