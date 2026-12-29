import type {
  ManualPageOverride,
  PdfPageMeta,
  Segment,
  VlmPageArtifact,
} from '../types/schemas.js';

export interface HydratedSegmentResult {
  segment: Segment;
  verified: boolean;
  source: 'manual' | 'vlm' | 'text' | 'none';
}

export function detectSuspiciousVlmSolving(text: string, isExerciseHint: boolean): string | null {
  const trimmed = text.trim();
  if (trimmed.length < 900) return null;
  const hasProblemCue = isExerciseHint || /(?:习题|练习题?)\s*\d+(?:[-–—.]\d+)?/.test(trimmed);
  if (!hasProblemCue) return null;
  if (/(?:参考答案|答案解析|习题解答|答案与提示|【解】|【解析】)/.test(trimmed)) return null;
  const solvingSignals = [
    /(?:^|\n)\s*(?:解|解答|证明)\s*[:：]/m,
    /(?:前向通路|单独回路|互不接触回路|梅森增益公式|由梅森)/,
    /(?:代入得|整理得|解得|综上所述|因此可得)/,
    /\\begin\{aligned\}/,
  ].filter((re) => re.test(trimmed)).length;
  if (solvingSignals >= 2) {
    return '疑似视觉模型在习题留白区自行补写了解答，请核对原书该页内容';
  }
  return null;
}

/**
 * Single source of truth for resolving effective segment text across JobEngine,
 * CourseNotesService.getCourseOverview, generateMoreQuestions, and citation-validator.
 *
 * Precedence: Manual Override > VLM OCR > PDF Text Layer.
 */
export function hydrateSegmentText(params: {
  segment: Segment;
  pageMeta?: PdfPageMeta;
  vlmArtifact?: VlmPageArtifact | null;
  manualOverride?: ManualPageOverride | null;
  allowVlm?: boolean;
}): HydratedSegmentResult {
  const { segment, pageMeta, vlmArtifact, manualOverride } = params;
  if (segment.kind !== 'pdf_page') {
    return {
      segment,
      verified: true,
      source: segment.text.trim() ? 'text' : 'none',
    };
  }

  const baseText = segment.originalText ?? segment.text;
  if (manualOverride && manualOverride.text.trim().length > 0) {
    return {
      segment: {
        ...segment,
        text: manualOverride.text,
        originalText: baseText,
        isManualOverride: true,
        manualOverrideAt: manualOverride.updatedAt,
        warning: undefined,
      },
      verified: true,
      source: 'manual',
    };
  }

  // If segment itself already carries persisted manual override (without passing separate artifact)
  if (manualOverride === undefined && segment.isManualOverride && segment.text.trim().length > 0) {
    return {
      segment: { ...segment, warning: undefined },
      verified: true,
      source: 'manual',
    };
  }

  const vlmAllowed = params.allowVlm ?? pageMeta?.ocrStatus === 'vlm_done';
  if (vlmAllowed && vlmArtifact && vlmArtifact.text.trim().length > 0) {
    const mergedText = baseText.trim()
      ? `${baseText}\n\n[VLM 识图]\n${vlmArtifact.text}`
      : vlmArtifact.text;
    return {
      segment: {
        ...segment,
        text: mergedText,
        originalText: baseText,
        vlmOcrText: vlmArtifact.text,
        isManualOverride: false,
        warning: undefined,
      },
      verified: true,
      source: 'vlm',
    };
  }

  return {
    segment: {
      ...segment,
      text: baseText,
      isManualOverride: false,
    },
    verified: segment.pageKind === 'text',
    source: baseText.trim() ? 'text' : 'none',
  };
}
