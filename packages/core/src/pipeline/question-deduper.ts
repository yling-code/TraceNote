import { sha256Hex } from '../storage/fs-store.js';
import type { Question } from '../types/schemas.js';
import { extractChar3Grams, jaccardSimilarity, normalizeForDedupe } from '../utils/text-utils.js';

export function computeQuestionDedupeHash(stem: string, answer: string): string {
  return sha256Hex(`${normalizeForDedupe(stem)}|${normalizeForDedupe(answer)}`, 16);
}

/**
 * Deduplicate questions across chapters via exact normalized hash + near-duplicate Jaccard (>= 0.85).
 */
export function deduplicateQuestions(questions: Question[]): Question[] {
  const seenHashes = new Set<string>();
  const kept: Question[] = [];
  const keptGramsByChapter = new Map<string, Array<Set<string>>>();

  for (const q of questions) {
    const hash = q.dedupeHash || computeQuestionDedupeHash(q.stem, q.answer);
    if (seenHashes.has(hash)) continue;

    const grams = extractChar3Grams(q.stem);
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
