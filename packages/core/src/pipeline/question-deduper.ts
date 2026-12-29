import { sha256Hex } from '../storage/fs-store.js';
import type { ChapterKind, ExerciseAnswerEntry, Question } from '../types/schemas.js';
import {
  extractMathAware3Grams,
  jaccardSimilarity,
  mathAwareContainmentRatio,
  normalizeForDedupe,
  normalizeMathPreservingForDedupe,
  normalizeSourceNumber,
} from '../utils/text-utils.js';

export function computeQuestionDedupeHash(
  stem: string,
  _answer?: string,
  options?: string[],
): string {
  const optsPart = options?.length
    ? `|${options.map((o) => normalizeMathPreservingForDedupe(o)).join(';')}`
    : '';
  return sha256Hex(`${normalizeMathPreservingForDedupe(stem)}${optsPart}`, 16);
}

/**
 * Determine whether two same-sourceNumber questions truly represent the same problem
 * (e.g., cross-batch overlap or re-extraction) rather than two distinct sections that both
 * restart numbering at "1" (e.g. "一、选择题 1" vs "二、填空题 1", or "A组 1" vs "B组 1").
 */
function isSameProblemByStem(a: Question, b: Question): boolean {
  const normA = normalizeForDedupe(a.stem);
  const normB = normalizeForDedupe(b.stem);
  if (!normA || !normB) return false;
  if (normA === normB) {
    if (a.type === 'choice' && b.type === 'choice' && a.options?.length && b.options?.length) {
      const optsA = a.options.map((o) => normalizeForDedupe(o)).join(';');
      const optsB = b.options.map((o) => normalizeForDedupe(o)).join(';');
      return optsA === optsB;
    }
    return true;
  }

  // Very short stems require exact normalized match to prevent false merges
  if (normA.length < 8 || normB.length < 8) return false;

  const shorter = a.stem.length <= b.stem.length ? a.stem : b.stem;
  const longer = a.stem.length <= b.stem.length ? b.stem : a.stem;
  const containment = mathAwareContainmentRatio(shorter, longer);
  const jaccard = jaccardSimilarity(extractMathAware3Grams(a.stem), extractMathAware3Grams(b.stem));

  if (a.type !== b.type) {
    return containment >= 0.85 || jaccard >= 0.78;
  }
  return containment >= 0.65 || jaccard >= 0.5;
}

const CHOICE_ANSWER_RE = /^[A-Ha-h](?:\s*[,，、/]\s*[A-Ha-h])*$/;

function mergeQuestionPair(primary: Question, incoming: Question): Question {
  const keepIncomingBody =
    incoming.stem.length + incoming.explanation.length >
    primary.stem.length + primary.explanation.length;
  const base = keepIncomingBody ? { ...incoming, id: primary.id } : { ...primary };
  const other = keepIncomingBody ? primary : incoming;

  // Prefer original non-inferred answer over inferred answer
  if (base.answerInferred && !other.answerInferred && other.answer.trim()) {
    base.answer = other.answer;
    base.answerInferred = false;
  }
  if (!base.sourceNumber && other.sourceNumber) {
    base.sourceNumber = other.sourceNumber;
  }
  const seenCites = new Set(base.citations.map((c) => `${c.kind}:${c.segmentId ?? c.label}`));
  for (const c of other.citations) {
    if (c.kind === 'inferred') continue;
    const key = `${c.kind}:${c.segmentId ?? c.label}`;
    if (!seenCites.has(key)) {
      seenCites.add(key);
      base.citations = [...base.citations.filter((x) => x.kind !== 'inferred'), c];
      base.inferred = false;
    }
  }
  base.dedupeHash = computeQuestionDedupeHash(base.stem, base.answer, base.options);
  return base;
}

/**
 * Deduplicate questions across chapters:
 * - Lecture chapters: exact normalized hash + math-aware 3-gram Jaccard (>= 0.78) within chapter.
 * - Exercise chapters (P0-4): lossless! Deduplicate ONLY exact stem+options hash OR same
 *   normalized sourceNumber WITH verified stem similarity (so "一、选择题 1" and "二、填空题 1"
 *   or "A组 1" and "B组 1" are NEVER merged/lost).
 */
export function deduplicateQuestions(
  questions: Question[],
  opts?: { chapterKinds?: Map<string, ChapterKind> },
): Question[] {
  const seenHashes = new Set<string>();
  const kept: Question[] = [];
  const keptGramsByChapter = new Map<string, Array<Set<string>>>();
  const keptIndicesByExSourceNum = new Map<string, number[]>();

  for (const q of questions) {
    const hash = computeQuestionDedupeHash(q.stem, q.answer, q.options);
    const kind = opts?.chapterKinds?.get(q.chapterId) ?? 'lecture';

    if (kind === 'exercise') {
      const normNum = normalizeSourceNumber(q.sourceNumber);
      if (normNum) {
        const key = `${q.chapterId}:${normNum}`;
        const prevIndices = keptIndicesByExSourceNum.get(key) ?? [];
        const matchIdx = prevIndices.find((idx) => isSameProblemByStem(kept[idx]!, q));
        if (matchIdx !== undefined) {
          kept[matchIdx] = mergeQuestionPair(kept[matchIdx]!, { ...q, dedupeHash: hash });
          seenHashes.add(kept[matchIdx]!.dedupeHash);
          continue;
        }
        if (seenHashes.has(hash)) continue;
        seenHashes.add(hash);
        keptIndicesByExSourceNum.set(key, [...prevIndices, kept.length]);
        kept.push({ ...q, dedupeHash: hash });
        continue;
      }
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);
      kept.push({ ...q, dedupeHash: hash });
      continue;
    }

    if (seenHashes.has(hash)) continue;
    const grams = extractMathAware3Grams(q.stem);
    const chapterGrams = keptGramsByChapter.get(q.chapterId) ?? [];
    const nearDup = chapterGrams.some((g) => jaccardSimilarity(grams, g) >= 0.78);
    if (nearDup) continue;

    seenHashes.add(hash);
    chapterGrams.push(grams);
    keptGramsByChapter.set(q.chapterId, chapterGrams);
    kept.push({ ...q, dedupeHash: hash });
  }

  return kept;
}

/**
 * Lossless cross-batch merger for a single exercise chapter:
 * 1. Backfills answer-key entries onto matching questions by normalized sourceNumber
 *    (section-aware when multiple sections reuse numbering like 1, 2, 3...).
 * 2. Merges duplicate sourceNumbers ONLY when stems actually match (preserving sibling sections).
 * 3. Resolves split-across-boundary partial stems ONLY between consecutive batch boundary pages
 *    via containmentRatio >= 0.80 (preserving the longer complete problem).
 */
export function mergeExerciseBatchQuestions(params: {
  batches: Array<{
    batchIndex: number;
    pageStart: number;
    pageEnd: number;
    questions: Question[];
    answerEntries: ExerciseAnswerEntry[];
  }>;
}): Question[] {
  const answersByNum = new Map<string, Array<{ entry: ExerciseAnswerEntry; used: boolean }>>();
  for (const b of params.batches) {
    for (const ae of b.answerEntries) {
      const key = normalizeSourceNumber(ae.sourceNumber);
      if (!key) continue;
      const list = answersByNum.get(key) ?? [];
      list.push({ entry: ae, used: false });
      answersByNum.set(key, list);
    }
  }

  // Count how many questions share each normalized sourceNumber to handle multi-section reuse safely
  const numQuestionCount = new Map<string, number>();
  for (const b of params.batches) {
    for (const rawQ of b.questions) {
      const normNum = normalizeSourceNumber(rawQ.sourceNumber);
      if (normNum) numQuestionCount.set(normNum, (numQuestionCount.get(normNum) ?? 0) + 1);
    }
  }

  const pickAnswerEntry = (normNum: string, q: Question): ExerciseAnswerEntry | undefined => {
    const candidates = answersByNum.get(normNum);
    if (!candidates?.length) return undefined;
    const totalWithNum = numQuestionCount.get(normNum) ?? 1;
    if (totalWithNum === 1 && candidates.length === 1) {
      return candidates[0]!.entry;
    }
    // Prefer unused entry matching choice-letter shape for choice questions, or non-letter for others
    const isChoice = q.type === 'choice';
    const typedMatch = candidates.find(
      (c) => !c.used && CHOICE_ANSWER_RE.test(c.entry.answer.trim()) === isChoice,
    );
    if (typedMatch) {
      typedMatch.used = true;
      return typedMatch.entry;
    }
    const firstUnused = candidates.find((c) => !c.used);
    if (firstUnused) {
      firstUnused.used = true;
      return firstUnused.entry;
    }
    return undefined;
  };

  const tagged: Array<{ q: Question; batchIndex: number; pageStart: number; pageEnd: number }> = [];
  for (const b of params.batches) {
    for (const rawQ of b.questions) {
      let q = { ...rawQ };
      const normNum = normalizeSourceNumber(q.sourceNumber);
      if (normNum) {
        const ansEntry = pickAnswerEntry(normNum, q);
        if (ansEntry) {
          const shouldBackfill =
            q.answerStatus !== 'user_edited' && (q.answerInferred || !q.answer.trim());
          if (shouldBackfill) {
            q = {
              ...q,
              answer: ansEntry.answer,
              answerInferred: false,
              answerStatus: 'official',
              confidence: 'high',
            };
          }
          // Append answer-page citations if not already present
          const seen = new Set(q.citations.map((c) => `${c.kind}:${c.segmentId ?? c.label}`));
          const extra = ansEntry.citations.filter(
            (c) => c.kind !== 'inferred' && !seen.has(`${c.kind}:${c.segmentId ?? c.label}`),
          );
          if (extra.length) {
            q = {
              ...q,
              citations: [...q.citations.filter((c) => c.kind !== 'inferred'), ...extra],
              inferred: false,
            };
          }
        }
      }
      q.dedupeHash = computeQuestionDedupeHash(q.stem, q.answer, q.options);
      tagged.push({ q, batchIndex: b.batchIndex, pageStart: b.pageStart, pageEnd: b.pageEnd });
    }
  }

  const kept: Array<{ q: Question; batchIndex: number; pageEnd: number; pageStart: number }> = [];
  const indicesByNum = new Map<string, number[]>();
  const seenHashes = new Set<string>();

  for (const item of tagged) {
    const q = item.q;
    const hash = computeQuestionDedupeHash(q.stem, q.answer, q.options);
    const normNum = normalizeSourceNumber(q.sourceNumber);

    if (normNum) {
      const prevIndices = indicesByNum.get(normNum) ?? [];
      const matchIdx = prevIndices.find((idx) => isSameProblemByStem(kept[idx]!.q, q));
      if (matchIdx !== undefined) {
        kept[matchIdx]!.q = mergeQuestionPair(kept[matchIdx]!.q, { ...q, dedupeHash: hash });
        seenHashes.add(kept[matchIdx]!.q.dedupeHash);
        continue;
      }
    }

    if (seenHashes.has(hash)) continue;

    // Boundary-only containment check for split cross-page half-stems
    let mergedAtBoundary = false;
    for (let i = kept.length - 1; i >= 0; i--) {
      const prev = kept[i]!;
      if (item.batchIndex - prev.batchIndex !== 1) continue;
      const prevPages = prev.q.citations
        .map((c) => c.page)
        .filter((p): p is number => p !== undefined);
      const curPages = q.citations.map((c) => c.page).filter((p): p is number => p !== undefined);
      const touchesBoundary =
        (!prevPages.length || prevPages.includes(prev.pageEnd)) &&
        (!curPages.length || curPages.includes(item.pageStart));
      if (!touchesBoundary) continue;

      const shorter = q.stem.length <= prev.q.stem.length ? q.stem : prev.q.stem;
      const longer = q.stem.length <= prev.q.stem.length ? prev.q.stem : q.stem;
      if (shorter.length >= 10 && mathAwareContainmentRatio(shorter, longer) >= 0.8) {
        prev.q = mergeQuestionPair(prev.q, { ...q, dedupeHash: hash });
        seenHashes.add(prev.q.dedupeHash);
        mergedAtBoundary = true;
        break;
      }
    }
    if (mergedAtBoundary) continue;

    seenHashes.add(hash);
    if (normNum) {
      const prevIndices = indicesByNum.get(normNum) ?? [];
      indicesByNum.set(normNum, [...prevIndices, kept.length]);
    }
    kept.push({ ...item, q: { ...q, dedupeHash: hash } });
  }

  return kept.map((k) => k.q);
}

/**
 * Filter newly generated candidate questions against existing chapter questions for "再来一组".
 * Rejects exact dedupeHash matches, math-aware 3-gram Jaccard >= 0.72, or containment >= 0.80.
 */
export function filterNewUniqueQuestions(
  existing: Question[],
  candidates: Question[],
  maxAccept?: number,
): { accepted: Question[]; droppedDuplicates: number } {
  const seenHashes = new Set<string>(
    existing.map((q) => q.dedupeHash || computeQuestionDedupeHash(q.stem, q.answer, q.options)),
  );
  const poolStems: Array<{ stem: string; grams: Set<string> }> = existing.map((q) => ({
    stem: q.stem,
    grams: extractMathAware3Grams(q.stem),
  }));

  const accepted: Question[] = [];
  let droppedDuplicates = 0;

  for (const cand of candidates) {
    if (maxAccept !== undefined && accepted.length >= maxAccept) break;
    const hash = cand.dedupeHash || computeQuestionDedupeHash(cand.stem, cand.answer, cand.options);
    if (seenHashes.has(hash)) {
      droppedDuplicates++;
      continue;
    }

    const candGrams = extractMathAware3Grams(cand.stem);
    const isNearDup = poolStems.some(
      (p) =>
        jaccardSimilarity(candGrams, p.grams) >= 0.72 ||
        mathAwareContainmentRatio(cand.stem, p.stem) >= 0.8 ||
        mathAwareContainmentRatio(p.stem, cand.stem) >= 0.8,
    );
    if (isNearDup) {
      droppedDuplicates++;
      continue;
    }

    seenHashes.add(hash);
    poolStems.push({ stem: cand.stem, grams: candGrams });
    accepted.push({ ...cand, dedupeHash: hash });
  }

  return { accepted, droppedDuplicates };
}
