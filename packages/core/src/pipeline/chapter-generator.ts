import {
  DEMO_COURSE_ID,
  DIAGRAM_PROMPT_GUIDANCE,
  PROMPT_VERSION,
  SCAN_PAGE_WARNING_TEXT,
  SCHEMA_VERSION,
} from '../types/constants.js';
import {
  ChapterNotesJSONSchema,
  ChapterQuestionsArtifactSchema,
  LLMChapterOutputSchema,
  type Chapter,
  type ChapterNotesJSON,
  type ChapterQuestionsArtifact,
  type CourseModality,
  type LLMChapterOutput,
  type Question,
  type Segment,
  type Source,
  type UsageStats,
} from '../types/schemas.js';
import { sha256Hex } from '../storage/fs-store.js';
import type { LLMProvider } from '../providers/types.js';
import { formatTimestamp } from '../utils/citation-format.js';
import { repairAndParseJson } from '../utils/json-repair.js';
import { getRecommendedQuestionRange } from '../utils/quiz-utils.js';
import {
  buildChapterRefContext,
  expandAndValidateRefs,
  validateSupplements,
  type ChapterRefContext,
} from './citation-validator.js';
import { computeQuestionDedupeHash } from './question-deduper.js';

export function computeChapterInputHash(params: {
  chapter: Chapter;
  segments: Segment[];
  providerModel: string;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
}): string {
  return sha256Hex(
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      promptVersion: PROMPT_VERSION,
      chapterId: params.chapter.id,
      title: params.chapter.title,
      providerModel: params.providerModel,
      pureTextMode: params.pureTextMode,
      alignment: params.chapter.alignment?.segmentIds ?? [],
      segments: params.segments.map((s) => ({
        id: s.id,
        pageKind: s.pageKind,
        vlmOk:
          s.page !== undefined && params.vlmVerifiedPages
            ? params.vlmVerifiedPages.has(`${s.sourceId}:${s.page}`)
            : undefined,
        text: s.text,
      })),
    }),
    16,
  );
}

/** Shared mapper used by both LLM generation and Demo Course seeding (zero duplication). */
export function materializeChapterOutput(params: {
  courseId: string;
  chapter: Chapter;
  parsed: LLMChapterOutput;
  ctx: ChapterRefContext;
  inputHash: string;
  hashModel?: string;
  providerModel: string;
  usage: UsageStats;
  generatedAt?: string;
}): { notes: ChapterNotesJSON; questionsArtifact: ChapterQuestionsArtifact } {
  const { courseId, chapter, parsed, ctx, inputHash, hashModel, providerModel, usage } = params;
  const now = params.generatedAt ?? new Date().toISOString();
  const cite = (refs: string[], isFormula = false) =>
    expandAndValidateRefs(refs, ctx, { isFormula });

  const notes = ChapterNotesJSONSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    promptVersion: PROMPT_VERSION,
    inputHash,
    hashModel,
    chapterKind: chapter.kind ?? 'lecture',
    courseId,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    generatedAt: now,
    providerModel,
    usage,
    summary: {
      overview: parsed.summary.overview,
      keyTakeaways: parsed.summary.keyTakeaways.map((p) => ({ text: p.text, ...cite(p.refs) })),
      examFocus: parsed.summary.examFocus.map((p) => ({ text: p.text, ...cite(p.refs) })),
    },
    formulas: parsed.formulas.map((f, i) => ({
      id: `${chapter.id}_f${i + 1}`,
      name: f.name,
      latex: f.latex,
      variables: f.variables,
      conditions: f.conditions,
      ...cite(f.refs, true),
    })),
    full: {
      concepts: parsed.full.concepts.map((c) => ({
        title: c.title,
        explanation: c.explanation,
        ...(c.diagram ? { diagram: c.diagram } : {}),
        ...cite(c.refs),
      })),
      derivations: parsed.full.derivations.map((d) => ({
        title: d.title,
        steps: d.steps,
        ...(d.diagram ? { diagram: d.diagram } : {}),
        ...cite(d.refs),
      })),
      examples: parsed.full.examples.map((e) => ({
        title: e.title,
        problem: e.problem,
        solution: e.solution,
        ...cite(e.refs),
      })),
      pitfalls: parsed.full.pitfalls.map((p) => ({ text: p.text, ...cite(p.refs) })),
    },
    supplements: validateSupplements(parsed.supplements, ctx),
    warnings: chapter.warnings.map((w) => w.message),
  });

  const usedQuestionIds = new Set<string>();
  const questions: Question[] = parsed.questions.map((q, i) => {
    const dedupeHash = computeQuestionDedupeHash(
      q.stem,
      q.answer,
      q.type === 'choice' ? q.options : undefined,
    );
    let id: string;
    if (courseId === DEMO_COURSE_ID) {
      id = `${chapter.id}_q${i + 1}`;
    } else {
      const baseId = `${chapter.id}_q_${dedupeHash.slice(0, 10)}`;
      id = baseId;
      let suffix = 2;
      while (usedQuestionIds.has(id)) {
        id = `${baseId}_${suffix++}`;
      }
    }
    usedQuestionIds.add(id);
    // Lecture-generated questions default to `inferred` unless explicitly marked non-inferred (or demo seed)
    const effectiveAnswerInferred =
      q.answerInferred !== undefined ? q.answerInferred : courseId !== DEMO_COURSE_ID;
    return {
      id,
      courseId,
      chapterId: chapter.id,
      sourceNumber: q.sourceNumber?.trim() || undefined,
      answerInferred: effectiveAnswerInferred,
      answerStatus: effectiveAnswerInferred ? 'inferred' : q.answer.trim() ? 'official' : 'pending',
      ...(q.diagram ? { diagram: q.diagram } : {}),
      type: q.type,
      difficulty: q.difficulty,
      stem: q.stem,
      options: q.type === 'choice' ? q.options : undefined,
      answer: q.answer,
      explanation: q.explanation,
      ...cite(q.refs, q.type === 'calculation'),
      dedupeHash,
    };
  });

  const questionsArtifact = ChapterQuestionsArtifactSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    inputHash,
    hashModel,
    courseId,
    chapterId: chapter.id,
    generatedAt: now,
    questions,
  });
  return { notes, questionsArtifact };
}

export const LECTURE_CHAPTER_SYSTEM_PROMPT = [
  '你是严谨的大学课程学习资料架构师。仅通过这一次调用输出合法 JSON，一次生成本章三层笔记与配套练习题。',
  '1. 正文用「纯文本 + $...$ / $$...$$ LaTeX + \\n 换行」，JSON 字符串内反斜杠双写（如 \\\\frac）。',
  '2. 每条内容必须填 refs 数组，且只能引用输入给定短号（如 ["P3"],["T002"],["§5"]），严禁编造编号。',
  '3. supplements（老师口头补充）：仅当提供了对齐逐字稿且确为讲义所无的额外解释时输出，refs 只能引逐字稿短号；无对齐或无新增时必须返回 []。',
  '4. 上限：keyTakeaways≤6, examFocus≤4, formulas≤8, concepts≤6, derivations≤3, examples≤3, pitfalls≤5, supplements≤4；questions 按用户提示中的建议题量输出，但若本章文本仅含目录、前言、参考文献等无实质学科知识点的内容，必须返回 questions: []（choice 题非空时必须含至少 2 个 options）。',
  '5. JSON 键：summary{overview,keyTakeaways[{text,refs}],examFocus[{text,refs}]}, formulas[{name,latex,variables,conditions,refs}], full{concepts[{title,explanation,diagram?,refs}],derivations[{title,steps:["步骤1","步骤2"],diagram?,refs}],examples[{title,problem,solution,refs}],pitfalls[{text,refs}]}, supplements[{title,content,refs}], questions[{type,difficulty,stem,options,answer,explanation,diagram?,refs}]。',
  '6. 枚举与类型严格约束：questions[].type 仅限 "choice" | "fill_blank" | "short_answer" | "calculation"；questions[].difficulty 仅限 "easy" | "medium" | "hard"；steps/options/refs 均为字符串数组；即使无内容也保留完整 full 对象（空数组用 []）。',
  `7. ${DIAGRAM_PROMPT_GUIDANCE}`,
  '8. 防废题铁律：严禁围绕图书目录、章节编排（如“第几章讲什么”）、前言/序言、内容简介、作者/出版社/版次/页码/ISBN 等元信息出题；若本章文本仅包含目录、导言说明、参考文献等无实质学科知识点的内容，允许且必须返回 questions: []（summary.overview 客观说明该部分性质即可），绝不为了凑题量编造水题。',
].join('\n');

export function buildLectureChapterUserPrompt(
  ctx: ChapterRefContext,
  questionRange: { min: number; max: number },
  effectiveChars: number,
): string {
  const isLong = questionRange.max >= 8;
  const lines = [
    `# 章节：${ctx.chapter.title}${ctx.chapter.parentTitle ? `（${ctx.chapter.parentTitle}）` : ''}`,
    `模态：${ctx.modality}；模式：${ctx.pureTextMode ? '纯文本模式(无VLM)' : '多模态模式'}；有效字符数：${effectiveChars}`,
    `本章建议题量：${questionRange.min}-${questionRange.max} 题${isLong ? '（长章请覆盖各核心考点，适当精简 concepts≤5、examples≤2 以免输出截断）' : ''}（仅为参考区间，绝不为凑题量编造水题；若文本仅含目录/前言/参考文献等无实质考点内容则必须返回 questions: []）`,
    '\n## 出题防废题铁律\n- 严禁围绕图书目录、章节编排（如“第几章讲什么”）、前言/序言、内容简介、作者/出版社/版次/页码/ISBN 等元信息出题。\n- 若本章文本仅包含目录、导言说明、参考文献等无实质学科知识点的内容，允许且必须返回 questions: []（summary.overview 简要客观说明该部分性质、其余无内容数组保持 [] 即可），绝不为了凑题量编造水题。',
  ];
  if (ctx.pdfRefs.length) {
    const refKinds = new Set(
      ctx.pdfRefs.map((ref) => ctx.refMap.get(ref.toUpperCase())?.source.kind).filter(Boolean),
    );
    const sectionHeader =
      refKinds.size === 1 && refKinds.has('pptx')
        ? '\n## PPTX 课件原文（短号 P*，含演讲者备注）'
        : refKinds.has('pptx')
          ? '\n## PDF / PPTX 课件原文（短号 P*）'
          : '\n## PDF 原文（短号 P*）';
    lines.push(sectionHeader);
    for (const ref of ctx.pdfRefs) {
      const seg = ctx.refMap.get(ref.toUpperCase())!.segment;
      lines.push(
        `[${ref}] ${seg.text.trim() || `[无文本层，类型=${seg.pageKind ?? 'scanned'}，勿编造]`}`,
      );
    }
  }
  const oralRefs = [...ctx.transcriptRefs, ...ctx.textRefs];
  if (oralRefs.length) {
    lines.push(
      ctx.modality === 'mixed'
        ? '\n## 已对齐课堂逐字稿（短号 T*/§*，可提炼讲义所无的口头补充）'
        : '\n## 逐字稿/文本（短号 T*/§*）',
    );
    for (const ref of oralRefs) {
      const seg = ctx.refMap.get(ref.toUpperCase())!.segment;
      lines.push(
        `[${ref}${seg.startSec !== undefined ? ` ${formatTimestamp(seg.startSec)}` : ''}] ${seg.text.trim()}`,
      );
    }
  } else if (ctx.modality === 'mixed') {
    lines.push('\n## 逐字稿对齐结果：未达阈值，supplements 必须返回 []。');
  }
  lines.push('\n请仅输出完整合法 JSON。');
  return lines.join('\n');
}

export interface GenerateChapterResult {
  notes: ChapterNotesJSON;
  questionsArtifact: ChapterQuestionsArtifact;
  attempts: number;
}

export async function generateChapterArtifacts(params: {
  courseId: string;
  chapter: Chapter;
  modality: CourseModality;
  pureTextMode: boolean;
  vlmVerifiedPages?: Set<string>;
  sources: Source[];
  segmentMap: Map<string, Segment>;
  llm: LLMProvider;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  inputHash: string;
  signal?: AbortSignal;
}): Promise<GenerateChapterResult> {
  const ctx = buildChapterRefContext(params);

  // Skip paid LLM calls completely when a chapter has zero readable text (e.g. pure-scan chapter without VLM)
  const hasReadableText = [...ctx.refMap.values()].some((e) => e.segment.text.trim().length > 0);
  if (!hasReadableText) {
    const now = new Date().toISOString();
    const firstRef = ctx.pdfRefs[0] ? [ctx.pdfRefs[0]] : [];
    const warnings = params.chapter.warnings.length
      ? params.chapter.warnings.map((w) => w.message)
      : [SCAN_PAGE_WARNING_TEXT];
    const placeholder = materializeChapterOutput({
      courseId: params.courseId,
      chapter: params.chapter,
      parsed: {
        summary: {
          overview: `本章全部页面暂无可读文本层（${SCAN_PAGE_WARNING_TEXT}），已跳过付费模型调用以避免幻觉编造。`,
          keyTakeaways: [
            { text: `本章节暂缺可读文本，请配置视觉模型（VLM）后重新构建。`, refs: firstRef },
          ],
          examFocus: [],
        },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [],
      },
      ctx,
      inputHash: params.inputHash,
      hashModel: params.llm.modelName,
      providerModel: 'skipped-unreadable-scan',
      usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY', attempts: 1 },
      generatedAt: now,
    });
    placeholder.notes.warnings = warnings;
    return { ...placeholder, attempts: 1 };
  }

  const effectiveChars = [...ctx.refMap.values()].reduce(
    (sum, e) => sum + e.segment.text.replace(/\s+/g, '').length,
    0,
  );
  const questionRange = getRecommendedQuestionRange(effectiveChars);
  const baseUserPrompt = buildLectureChapterUserPrompt(ctx, questionRange, effectiveChars);
  let lastError: unknown;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalEstimatedCost = 0;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const userPrompt =
      attempt === 1
        ? baseUserPrompt
        : `${baseUserPrompt}\n\n[重试提示] 上次输出失败（${String(lastError)}），请精简文本并输出完整闭合 JSON。`;

    const res = await params.llm.completeJson({
      systemPrompt: LECTURE_CHAPTER_SYSTEM_PROMPT,
      userPrompt,
      jsonMode: params.jsonMode,
      maxOutputTokens: params.maxOutputTokens,
      signal: params.signal,
      meta: {
        courseId: params.courseId,
        chapterId: params.chapter.id,
        chapterTitle: params.chapter.title,
        hasAlignment: params.chapter.alignment !== null,
        pdfRefs: ctx.pdfRefs,
        transcriptRefs: ctx.transcriptRefs,
        textRefs: ctx.textRefs,
        taskKind: 'lecture_chapter',
        unitKey: `chapter:${params.chapter.id}`,
        targetQuestionCount: questionRange.min,
      },
    });
    totalInputTokens += res.inputTokens;
    totalOutputTokens += res.outputTokens;
    totalEstimatedCost = Math.round((totalEstimatedCost + res.estimatedCost) * 10000) / 10000;

    if (res.finishReason === 'length') {
      lastError = new Error('LLM 输出触发长度截断 (finish_reason=length)');
      continue;
    }
    try {
      const parsed = LLMChapterOutputSchema.parse(repairAndParseJson(res.content));
      const materialized = materializeChapterOutput({
        courseId: params.courseId,
        chapter: params.chapter,
        parsed,
        ctx,
        inputHash: params.inputHash,
        hashModel: params.llm.modelName,
        providerModel: res.model,
        usage: {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCost: totalEstimatedCost,
          currency: res.currency,
          attempts: attempt,
        },
      });
      return { ...materialized, attempts: attempt };
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `章节 ${params.chapter.id}（${params.chapter.title}）单次结构化生成失败：${String(lastError)}`,
  );
}
