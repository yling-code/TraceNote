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
