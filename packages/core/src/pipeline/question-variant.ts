import type { LLMProvider } from '../providers/types.js';
import { ValidationError } from '../storage/fs-store.js';
import { DIAGRAM_PROMPT_GUIDANCE } from '../types/constants.js';
import {
  LLMMoreQuestionsOutputSchema,
  type Chapter,
  type CourseModality,
  type Currency,
  type LLMMoreQuestionsOutput,
  type Question,
  type QuestionType,
  type Segment,
  type Source,
  type UsageStats,
} from '../types/schemas.js';
import { repairAndParseJson } from '../utils/json-repair.js';
import {
  extractMathAware3Grams,
  jaccardSimilarity,
  mathAwareContainmentRatio,
  normalizeForDedupe,
  normalizeMathPreservingForDedupe,
} from '../utils/text-utils.js';
import {
  buildChapterRefContext,
  expandAndValidateRefs,
  type ChapterRefContext,
} from './citation-validator.js';
import { computeQuestionDedupeHash } from './question-deduper.js';

export type QuestionVariantCount = 1 | 2 | 3;

export const QUESTION_VARIANT_SYSTEM_PROMPT = [
  '你是严谨的大学课程变式命题与错题强化专家。根据给定原题（题干、参考答案、解析、题型、难度、用户错题笔记），仅输出合法 JSON，命制同考点变式强化题。',
  '1. 核心要求：保留原题相同的核心考点、定理与解题方法，但必须实质性更换已知数值、函数形式、边界条件或提问角度，严禁原题复述或仅作同义词替换。',
  '2. 题型硬约束：每道变式题的 type 必须与原题题型保持严格一致（choice / fill_blank / short_answer / calculation）；choice 题必须含至少 2 个非空 options。',
  '3. 严禁与「已有题干清单」重复；每道变式题的题干、参考答案与分步解析都必须非空、自洽可解。',
  '4. 若提供了「用户错题笔记」，请针对用户易错环节在变式题干或解析中做针对性强化与提醒。',
  '5. 正文用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '6. JSON 结构：{"questions":[{"type":"<与原题相同>","difficulty":"easy"|"medium"|"hard","stem":"...","options":["A. ...","B. ...","C. ...","D. ..."],"answer":"...","explanation":"...","diagram?":{...},"refs":["P1"]}]}；未给可用引用短号时 refs 传 []。',
  `7. ${DIAGRAM_PROMPT_GUIDANCE}`,
].join('\n');

export function normalizeVariantCount(raw?: number): QuestionVariantCount {
  if (raw === undefined || raw === null) return 2;
  if (raw === 1 || raw === 2 || raw === 3) return raw;
  const rounded = Math.round(raw);
  if (rounded <= 1) return 1;
  if (rounded >= 3) return 3;
  return 2;
}

export function formatVariantSourceLabel(question: Pick<Question, 'id' | 'sourceNumber'>): string {
  if (question.sourceNumber?.trim()) return question.sourceNumber.trim();
  return `原题 ${question.id}`;
}

function summarizeExistingStem(stem: string, maxChars = 180): string {
  const compact = stem.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  // Preserve head + tail (which typically contains key distinguishing parameters/math)
  const headLen = Math.floor(maxChars * 0.6);
  const tailLen = maxChars - headLen - 3;
  return `${compact.slice(0, headLen)}...${compact.slice(compact.length - tailLen)}`;
}

export function buildQuestionVariantUserPrompt(params: {
  sourceQuestion: Question;
  chapter?: Pick<Chapter, 'id' | 'title'>;
  count: QuestionVariantCount;
  requestCount?: number;
  existingQuestions: Question[];
  allowedRefs?: string[];
}): string {
  const { sourceQuestion, chapter, count, existingQuestions, allowedRefs } = params;
  const requestCount = Math.max(count, Math.min(5, Math.round(params.requestCount ?? count)));
  const targetLine =
    requestCount > count
      ? `目标产出：请生成 ${requestCount} 道互不重复且不同于原题的同考点变式候选题（系统将自动去重择优保留 ${count} 道；必须保留相同核心考点与解题方法，实质更换已知数值/函数形式/条件/问法）。`
      : `目标产出：请生成 ${count} 道互不重复的同考点变式强化题（保留相同核心考点与解题方法，实质更换已知数值/函数形式/条件/问法）。`;

  const lines: string[] = [
    `# 错题同考点变式强化出题任务`,
    `所属章节：${chapter?.title ?? sourceQuestion.chapterId}`,
    targetLine,
    `题型强制要求：每道变式题的 type 必须严格等于 "${sourceQuestion.type}"（难度建议贴近 "${sourceQuestion.difficulty}" 或略作梯度微调）。`,
    '',
    '## 原题信息',
    `- 原题标识：${formatVariantSourceLabel(sourceQuestion)}`,
    `- 题型：${sourceQuestion.type} | 难度：${sourceQuestion.difficulty}`,
    `- 原题干：\n${sourceQuestion.stem.trim()}`,
  ];

  if (sourceQuestion.type === 'choice' && sourceQuestion.options?.length) {
    lines.push('- 原选项：');
    for (const opt of sourceQuestion.options) {
      lines.push(`  - ${opt.trim()}`);
    }
  }
  if (sourceQuestion.answer.trim()) {
    lines.push(`- 原参考答案：${sourceQuestion.answer.trim()}`);
  }
  if (sourceQuestion.explanation.trim()) {
    lines.push(`- 原解析：${sourceQuestion.explanation.trim()}`);
  }
  if (sourceQuestion.userNote?.trim()) {
    lines.push(`- 用户错题笔记（重点针对该薄弱点强化）：\n${sourceQuestion.userNote.trim()}`);
  }

  if (allowedRefs && allowedRefs.length > 0) {
    lines.push(`\n## 允许引用短号（refs 仅限以下短号或 []）`);
    lines.push(allowedRefs.join(', '));
  }

  // Prioritize ALL existing variants of `sourceQuestion` first so multi-round generation never drops earlier variants!
  const ownVariants = existingQuestions.filter(
    (q) => q.id !== sourceQuestion.id && q.variantOfQuestionId === sourceQuestion.id,
  );
  const otherQuestions = existingQuestions.filter(
    (q) => q.id !== sourceQuestion.id && q.variantOfQuestionId !== sourceQuestion.id,
  );
  const prioritized = [
    sourceQuestion,
    ...ownVariants,
    ...otherQuestions.slice(-Math.max(0, 40 - 1 - ownVariants.length)),
  ].slice(0, 40);

  const existingSummary = prioritized.map(
    (q, i) => `${i + 1}. ${summarizeExistingStem(q.stem, 180)}`,
  );
  if (existingSummary.length > 0) {
    lines.push('\n## 已有题干清单（严禁重复或同义改写）');
    lines.push(...existingSummary);
  }

  lines.push('\n请仅输出合法 JSON 对象本身，不要使用 Markdown 代码围栏，也不要附加任何解释文字。');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Bidirectional Math-Aware & Paraphrase-Aware Variant Deduplication
// ---------------------------------------------------------------------------

interface VariantMathSignature {
  exactMathExprs: string[];
  numericValues: string[];
  skeletonExprs: string[];
  hasMathOrNumbers: boolean;
}

function extractMathAndNumberSignature(stem: string, options?: string[]): VariantMathSignature {
  const combined = [stem, ...(options ?? [])].join(' ').normalize('NFKC');
  const exactMathExprs: string[] = [];

  // 1. Extract explicit `$...$`, `$$...$$`, `\(...\)`, `\[...\]` segments
  const delimRe = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;
  let m: RegExpExecArray | null;
  while ((m = delimRe.exec(combined)) !== null) {
    const inner = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    const norm = normalizeMathPreservingForDedupe(inner);
    if (norm) exactMathExprs.push(norm);
  }

  // 2. Also capture bare equations/expressions when no `$` delimiters were used (e.g. `f(x)=x^3-3x`)
  if (exactMathExprs.length === 0) {
    const bareExprRe = /[a-zA-Z](?:\([a-zA-Z0-9,\s]+\))?\s*=\s*[^\s，。！？；,;]+/g;
    while ((m = bareExprRe.exec(combined)) !== null) {
      const norm = normalizeMathPreservingForDedupe(m[0]!);
      if (norm) exactMathExprs.push(norm);
    }
  }

  // 3. Extract numeric constants (integers & decimals, normalizing minus); exclude year/question labels in plain text
  const numSource =
    exactMathExprs.length > 0 ? exactMathExprs.join(' ') : stripNonParameterYearAndLabels(combined);
  const numericValues = (numSource.match(/\d+(?:\.\d+)?/g) ?? []).map((n) =>
    n.replace(/^0+(?=\d)/, ''),
  );

  // 4. Math skeleton (numbers masked to `#`)
  const skeletonExprs = exactMathExprs.map((e) => e.replace(/\d+(?:\.\d+)?/g, '#'));

  return {
    exactMathExprs,
    numericValues,
    skeletonExprs,
    hasMathOrNumbers: exactMathExprs.length > 0 || numericValues.length > 0,
  };
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const CONCEPT_SYNONYM_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/请说明|试说明|简述|试述|试确定|试求|求证|说明|阐述|写出|列举|回答/g, ''],
  [/成立所需要满足的|所需要满足的|必须满足的|需要满足的|所满足的|应该满足的|成立的/g, ''],
  [/以及它的|以及其|及其|以及|和|与/g, ''],
  [/三项|三个|3项|3个/g, '3'],
  [/两项|两个|二项|二个|2项|2个/g, '2'],
  [/四项|四个|4项|4个/g, '4'],
  [/基本前提|前提条件|基本条件|必要条件|充分条件|前提/g, '条件'],
  [/增减区间|增减性/g, '单调区间'],
  [/极大值和极小值|极大极小值|极大值极小值/g, '极值'],
  [/一阶导数|导函数/g, '导数'],
];

function stripNonParameterYearAndLabels(text: string): string {
  return text
    .replace(/(?:19|20)\d{2}\s*年/g, ' ')
    .replace(/第\s*\d+\s*题/g, ' ')
    .replace(/(?:习题|练习题?|复习题|思考题|自测题)\s*\d+(?:\s*[-–—.]\s*\d+)*/g, ' ')
    .replace(/题号\s*\d+/g, ' ')
    .replace(/(?<![\u4e00-\u9fff])例\s*\d+(?:\s*[-.]\s*\d+)?/g, ' ');
}

function canonicalizeConceptualText(raw: string): string {
  let s = stripNonParameterYearAndLabels(raw.normalize('NFKC')).toLowerCase().replace(/\s+/g, '');
  for (const [re, rep] of CONCEPT_SYNONYM_REPLACEMENTS) {
    s = s.replace(re, rep);
  }
  return s.replace(/[，。！？；：“”‘’（）【】《》、,.!?;:'"()[\]{}]/g, '');
}

function isVariantDuplicateOrParaphrase(
  cand: Question,
  ref: Question,
  candSig: VariantMathSignature,
  refSig: VariantMathSignature,
): boolean {
  // 1. Exact math-preserving content hash match -> always duplicate
  const candHash = computeQuestionDedupeHash(
    cand.stem,
    cand.answer,
    cand.type === 'choice' ? cand.options : undefined,
  );
  const refHash = computeQuestionDedupeHash(
    ref.stem,
    ref.answer,
    ref.type === 'choice' ? ref.options : undefined,
  );
  if (candHash === refHash) return true;

  // 2. Both contain math expressions or numeric parameters:
  //    Separate parameter change from pure synonym rephrasing!
  if (candSig.hasMathOrNumbers && refSig.hasMathOrNumbers) {
    const sameExactMath =
      candSig.exactMathExprs.length > 0 &&
      refSig.exactMathExprs.length > 0 &&
      arraysEqual(candSig.exactMathExprs, refSig.exactMathExprs);
    const sameNumbers =
      candSig.numericValues.length > 0 &&
      refSig.numericValues.length > 0 &&
      arraysEqual(candSig.numericValues, refSig.numericValues);

    // 2a. Identical mathematical formulas AND zero numeric change -> check if it's a pure synonym paraphrase!
    if (
      sameExactMath &&
      (sameNumbers || (candSig.numericValues.length === 0 && refSig.numericValues.length === 0))
    ) {
      // If canonicalized prose or answer is also similar, this is a zero-parameter-change paraphrase -> REJECT!
      const candAnsNorm = normalizeMathPreservingForDedupe(cand.answer);
      const refAnsNorm = normalizeMathPreservingForDedupe(ref.answer);
      const sameAnswer = Boolean(candAnsNorm && refAnsNorm && candAnsNorm === refAnsNorm);
      const canonCand = canonicalizeConceptualText(cand.stem);
      const canonRef = canonicalizeConceptualText(ref.stem);
      const canonSim = jaccardSimilarity(
        extractMathAware3Grams(canonCand),
        extractMathAware3Grams(canonRef),
      );
      if (
        sameAnswer ||
        canonSim >= 0.45 ||
        mathAwareContainmentRatio(canonCand, canonRef) >= 0.55 ||
        mathAwareContainmentRatio(canonRef, canonCand) >= 0.55
      ) {
        return true;
      }
      // Even if wording changed heavily, identical non-trivial formula (length >= 6) with identical numbers is NOT a valid numeric variant
      if (candSig.exactMathExprs.join('').length >= 6) {
        return true;
      }
    }

    // 2b. Genuine numeric / formula parameter change (e.g. `3x^2-12x+20` -> `5x^2-14x+20`):
    //     Do NOT reject just because surrounding Chinese word-problem boilerplate shares high 3-gram Jaccard!
    const mathChanged =
      !arraysEqual(candSig.exactMathExprs, refSig.exactMathExprs) ||
      !arraysEqual(candSig.numericValues, refSig.numericValues);
    if (mathChanged) {
      return false;
    }
  }

  // 3. Pure conceptual / text-only questions (no math or numbers changed):
  //    Check both raw 3-gram similarity AND synonym-canonicalized concept overlap!
  const candCanon = canonicalizeConceptualText(cand.stem);
  const refCanon = canonicalizeConceptualText(ref.stem);
  if (candCanon && refCanon && candCanon === refCanon) {
    return true;
  }

  const candCanonGrams = extractMathAware3Grams(candCanon);
  const refCanonGrams = extractMathAware3Grams(refCanon);
  if (
    jaccardSimilarity(candCanonGrams, refCanonGrams) >= 0.55 ||
    mathAwareContainmentRatio(candCanon, refCanon) >= 0.7 ||
    mathAwareContainmentRatio(refCanon, candCanon) >= 0.7
  ) {
    return true;
  }

  const candGrams = extractMathAware3Grams(cand.stem);
  const refGrams = extractMathAware3Grams(ref.stem);
  if (
    jaccardSimilarity(candGrams, refGrams) >= 0.72 ||
    mathAwareContainmentRatio(cand.stem, ref.stem) >= 0.8 ||
    mathAwareContainmentRatio(ref.stem, cand.stem) >= 0.8
  ) {
    return true;
  }

  // Also reject pure conceptual paraphrases that produce the exact same short normalized answer & share domain subject
  if (!candSig.hasMathOrNumbers && !refSig.hasMathOrNumbers) {
    const normA = normalizeForDedupe(cand.answer);
    const normB = normalizeForDedupe(ref.answer);
    if (
      normA.length >= 6 &&
      normA === normB &&
      jaccardSimilarity(candCanonGrams, refCanonGrams) >= 0.35
    ) {
      return true;
    }
  }

  return false;
}

export function materializeQuestionVariants(params: {
  courseId: string;
  chapterId: string;
  sourceQuestion: Question;
  parsed: LLMMoreQuestionsOutput;
  existingQuestions: Question[];
  maxAccept: QuestionVariantCount;
  refContext?: ChapterRefContext;
  allowedTypes?: QuestionType[];
}): {
  added: Question[];
  droppedDuplicates: number;
  rejectedInvalid: number;
  rejectedStems: string[];
} {
  const { courseId, chapterId, sourceQuestion, parsed, existingQuestions, maxAccept, refContext } =
    params;

  const allowedTypeSet = new Set<QuestionType>(
    params.allowedTypes?.length ? params.allowedTypes : [sourceQuestion.type],
  );
  const existingIds = new Set(existingQuestions.map((q) => q.id));
  existingIds.add(sourceQuestion.id);

  const variantOfLabel = formatVariantSourceLabel(sourceQuestion);
  const candidates: Question[] = [];
  const rejectedStems: string[] = [];
  let rejectedInvalid = 0;

  for (const q of parsed.questions) {
    const trimmedStem = q.stem.trim();
    const trimmedAnswer = q.answer.trim();
    const trimmedExplanation = q.explanation.trim();

    // Drop blank candidates or mismatched question types defensively
    if (!trimmedStem || !trimmedAnswer || !trimmedExplanation) {
      rejectedInvalid++;
      rejectedStems.push(`[空白题干/答案/解析] ${trimmedStem.slice(0, 60) || '(空)'}`);
      continue;
    }
    if (!allowedTypeSet.has(q.type)) {
      rejectedInvalid++;
      rejectedStems.push(
        `[题型不符 ${q.type}!= ${sourceQuestion.type}] ${trimmedStem.slice(0, 60)}`,
      );
      continue;
    }
    const cleanOptions =
      q.type === 'choice' ? (q.options ?? []).map((o) => o.trim()).filter(Boolean) : undefined;
    if (q.type === 'choice' && (!cleanOptions || cleanOptions.length < 2)) {
      rejectedInvalid++;
      rejectedStems.push(`[选择题选项不足] ${trimmedStem.slice(0, 60)}`);
      continue;
    }

    // Provenance: variant stems are ALWAYS AI-generated (`inferred: true`, `answerInferred: true`).
    // NEVER borrow sourceQuestion's PDF page citation when `q.refs` is empty or fails validation!
    let citations: Question['citations'] = [
      { kind: 'inferred', label: `变式强化（源自 ${variantOfLabel}）`, confidence: 'medium' },
    ];
    const inferred = true;
    let confidence: Question['confidence'] = 'medium';

    if (refContext && q.refs.length > 0) {
      const validated = expandAndValidateRefs(q.refs, refContext, {
        isFormula: q.type === 'calculation',
      });
      const validConcrete = validated.citations.filter((c) => c.kind !== 'inferred');
      if (validConcrete.length > 0) {
        citations = validConcrete;
        confidence = validated.confidence === 'high' ? 'medium' : validated.confidence;
      }
    }

    const dedupeHash = computeQuestionDedupeHash(trimmedStem, trimmedAnswer, cleanOptions);
    let id = `${chapterId}_qv_${dedupeHash.slice(0, 8)}`;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `${chapterId}_qv_${dedupeHash.slice(0, 8)}_${suffix++}`;
    }
    existingIds.add(id);

    candidates.push({
      id,
      courseId,
      chapterId,
      variantOfQuestionId: sourceQuestion.id,
      variantOfLabel,
      answerInferred: true,
      answerStatus: 'inferred',
      ...(q.diagram ? { diagram: q.diagram } : {}),
      type: q.type,
      difficulty: q.difficulty,
      stem: trimmedStem,
      options: cleanOptions,
      answer: trimmedAnswer,
      explanation: trimmedExplanation,
      citations,
      inferred,
      confidence,
      dedupeHash,
    });
  }

  // Always include sourceQuestion in the dedupe pool so a verbatim/paraphrased repeat is rejected
  const dedupePool = existingQuestions.some((q) => q.id === sourceQuestion.id)
    ? [...existingQuestions]
    : [sourceQuestion, ...existingQuestions];
  const poolSigs = dedupePool.map((q) => ({
    q,
    sig: extractMathAndNumberSignature(q.stem, q.options),
  }));

  const accepted: Question[] = [];
  let droppedDuplicates = 0;

  for (const cand of candidates) {
    if (accepted.length >= maxAccept) break;
    const candSig = extractMathAndNumberSignature(cand.stem, cand.options);
    const isDup = poolSigs.some((p) => isVariantDuplicateOrParaphrase(cand, p.q, candSig, p.sig));
    if (isDup) {
      droppedDuplicates++;
      rejectedStems.push(cand.stem.slice(0, 80));
      continue;
    }
    poolSigs.push({ q: cand, sig: candSig });
    accepted.push(cand);
  }

  return { added: accepted, droppedDuplicates, rejectedInvalid, rejectedStems };
}

export interface GenerateQuestionVariantsResult {
  added: Question[];
  droppedDuplicates: number;
  usage: UsageStats;
}

export async function generateQuestionVariantsWithLLM(params: {
  courseId: string;
  chapter: Chapter;
  sourceQuestion: Question;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  sources: Source[];
  segmentMap: Map<string, Segment>;
  existingQuestions: Question[];
  llm: LLMProvider;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  count?: QuestionVariantCount;
  signal?: AbortSignal;
}): Promise<GenerateQuestionVariantsResult> {
  const count = normalizeVariantCount(params.count);

  const refCtx = buildChapterRefContext({
    chapter: params.chapter,
    modality: params.modality,
    pureTextMode: params.pureTextMode,
    vlmVerifiedPages: params.vlmVerifiedPages,
    sources: params.sources,
    segmentMap: params.segmentMap,
  });
  const allowedRefs = [...refCtx.pdfRefs, ...refCtx.transcriptRefs, ...refCtx.textRefs];

  let lastError: unknown;
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let currency: Currency = 'CNY';
  const collected: Question[] = [];
  let totalDropped = 0;
  let totalInvalid = 0;
  const rejectedFeedback: string[] = [];

  for (let attempt = 1; attempt <= 2; attempt++) {
    const remainingNeeded = (count - collected.length) as QuestionVariantCount;
    if (remainingNeeded <= 0) break;
    const requestCount = Math.min(4, remainingNeeded + 1);
    const currentPool = [...params.existingQuestions, ...collected];

    const basePrompt = buildQuestionVariantUserPrompt({
      sourceQuestion: params.sourceQuestion,
      chapter: params.chapter,
      count: remainingNeeded,
      requestCount,
      existingQuestions: currentPool,
      allowedRefs,
    });

    const userPrompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\n[重试提示] ${
            lastError ? `上次输出失败（${String(lastError)}），` : ''
          }${
            rejectedFeedback.length > 0
              ? `以下候选因重复/同义复述或题型不符被拒：${rejectedFeedback.slice(-4).join('；')}。`
              : ''
          }请务必实质更换已知数值、函数形式或提问角度，严格保持 type="${params.sourceQuestion.type}"，并输出完整合法 JSON。`;

    const res = await params.llm.completeJson({
      systemPrompt: QUESTION_VARIANT_SYSTEM_PROMPT,
      userPrompt,
      jsonMode: params.jsonMode,
      maxOutputTokens: params.maxOutputTokens,
      signal: params.signal,
      meta: {
        courseId: params.courseId,
        chapterId: params.chapter.id,
        chapterTitle: params.chapter.title,
        hasAlignment: params.chapter.alignment !== null,
        pdfRefs: refCtx.pdfRefs,
        transcriptRefs: refCtx.transcriptRefs,
        textRefs: refCtx.textRefs,
        taskKind: 'question_variant',
        unitKey: `question_variant:${params.sourceQuestion.id}:${currentPool.length}:a${attempt}`,
        targetQuestionCount: requestCount,
        existingStemCount: currentPool.length,
        sourceQuestionId: params.sourceQuestion.id,
        sourceQuestionType: params.sourceQuestion.type,
        sourceQuestionDifficulty: params.sourceQuestion.difficulty,
      },
    });
    totalIn += res.inputTokens;
    totalOut += res.outputTokens;
    totalCost = Math.round((totalCost + res.estimatedCost) * 10000) / 10000;
    currency = res.currency;

    if (res.finishReason === 'length') {
      lastError = new Error('变式题输出触发长度截断 (finish_reason=length)');
      continue;
    }

    try {
      const parsed = LLMMoreQuestionsOutputSchema.parse(repairAndParseJson(res.content));
      const { added, droppedDuplicates, rejectedInvalid, rejectedStems } =
        materializeQuestionVariants({
          courseId: params.courseId,
          chapterId: params.chapter.id,
          sourceQuestion: params.sourceQuestion,
          parsed,
          existingQuestions: currentPool,
          maxAccept: remainingNeeded,
          refContext: refCtx,
        });
      collected.push(...added);
      totalDropped += droppedDuplicates;
      totalInvalid += rejectedInvalid;
      rejectedFeedback.push(...rejectedStems);

      if (collected.length >= count) {
        return {
          added: collected.slice(0, count),
          droppedDuplicates: totalDropped,
          usage: {
            inputTokens: totalIn,
            outputTokens: totalOut,
            estimatedCost: totalCost,
            currency,
            attempts: attempt,
          },
        };
      }
      lastError =
        added.length === 0
          ? new Error('本轮生成的候选变式全部与已有题库重复或题型不符')
          : new Error(`仅获得 ${collected.length}/${count} 道有效变式，尝试补足`);
    } catch (err) {
      lastError = err;
    }
  }

  if (collected.length > 0) {
    return {
      added: collected.slice(0, count),
      droppedDuplicates: totalDropped,
      usage: {
        inputTokens: totalIn,
        outputTokens: totalOut,
        estimatedCost: totalCost,
        currency,
        attempts: 2,
      },
    };
  }

  if (totalDropped > 0 || totalInvalid > 0) {
    throw new ValidationError(
      `题目 ${params.sourceQuestion.id} 生成的候选变式题全部被过滤（重复或同义复述 ${totalDropped} 题，题型/格式不符 ${totalInvalid} 题），请稍后重试或手动桥接指定新参数。`,
    );
  }

  throw new Error(`题目 ${params.sourceQuestion.id} 生成同考点变式题失败：${String(lastError)}`);
}
