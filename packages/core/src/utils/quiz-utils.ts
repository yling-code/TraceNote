import { FORMULA_DENSE_WARNING_TEXT, SCAN_PAGE_WARNING_TEXT } from '../types/constants.js';
import type { PdfPageMeta, Question } from '../types/schemas.js';

const CHOICE_PREFIX_RE = /^([A-Ha-h])\s*[.、)）:：]\s*(.*)$/;

/** Shared delimiter normalizer used by both Anki export and web MathText rendering. */
export function stripMathDelimiters(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4) return s.slice(2, -2).trim();
  if (s.startsWith('\\[') && s.endsWith('\\]') && s.length >= 4) return s.slice(2, -2).trim();
  if (s.startsWith('\\(') && s.endsWith('\\)') && s.length >= 4) return s.slice(2, -2).trim();
  if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) return s.slice(1, -1).trim();
  return s;
}

/** Deterministic choice-question grading owned by core/shared (avoids prefixless first-char false positives). */
export function gradeChoiceAnswer(
  question: Pick<Question, 'answer' | 'options'>,
  selectedOption?: string,
): boolean {
  if (!selectedOption?.trim()) return false;
  const picked = selectedOption.trim();
  const ans = question.answer.trim();
  if (picked === ans) return true;

  const opts = question.options ?? [];
  const allPrefixed = opts.length >= 2 && opts.every((o) => CHOICE_PREFIX_RE.test(o.trim()));
  const pickedMatch = CHOICE_PREFIX_RE.exec(picked);
  const ansMatch = CHOICE_PREFIX_RE.exec(ans);

  if (allPrefixed && pickedMatch) {
    const pickedLetter = pickedMatch[1]!.toUpperCase();
    if (/^[A-Ha-h]$/.test(ans)) return pickedLetter === ans.toUpperCase();
    if (ansMatch) return pickedLetter === ansMatch[1]!.toUpperCase();
    return pickedMatch[2]!.trim() === ans;
  }

  // No letter prefixes on options: allow matching answer letter (A/B/C/D) only by option index
  if (/^[A-Ha-h]$/.test(ans) && opts.length >= 2) {
    const idx = ans.toUpperCase().charCodeAt(0) - 65;
    if (idx >= 0 && idx < opts.length) return opts[idx]!.trim() === picked;
  }
  return picked.toLowerCase() === ans.toLowerCase();
}

/** Single source of truth for displaying current PDF page OCR/degradation warnings. */
export function resolvePdfPageWarning(
  pageMeta: PdfPageMeta | undefined,
  hasVlm: boolean,
): string | undefined {
  if (!pageMeta) return undefined;
  if (pageMeta.ocrStatus === 'vlm_failed') return pageMeta.warning || SCAN_PAGE_WARNING_TEXT;
  if (pageMeta.ocrStatus === 'vlm_done') return undefined;
  if (!hasVlm) {
    if (pageMeta.kind === 'scanned') return SCAN_PAGE_WARNING_TEXT;
    if (pageMeta.kind === 'formula_dense') return FORMULA_DENSE_WARNING_TEXT;
  }
  return undefined;
}
