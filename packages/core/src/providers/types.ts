import type { Currency } from '../types/schemas.js';

export interface TextCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Optional metadata used by MockProvider / call ledger */
  meta?: {
    courseId: string;
    chapterId: string;
    chapterTitle: string;
    hasAlignment: boolean;
    pdfRefs: string[];
    transcriptRefs: string[];
    textRefs: string[];
    taskKind?:
      | 'lecture_chapter'
      | 'exercise_batch'
      | 'more_questions'
      | 'question_variant'
      | 'solve_question'
      | 'question_tutor'
      | 'answer_key_extract';
    exerciseSolveMode?: 'extract_only' | 'solve_all';
    unitKey?: string;
    batchIndex?: number;
    targetQuestionCount?: number;
    existingStemCount?: number;
    sourceQuestionId?: string;
    sourceQuestionType?: string;
    sourceQuestionDifficulty?: string;
    pageRange?: { start: number; end: number };
  };
}

export interface TextCompletionResponse {
  content: string;
  model: string;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  currency: Currency;
}

export interface VisionOcrRequest {
  pngBuffer: Buffer;
  /** Optional additional page PNG buffers for multi-page vision tasks (e.g., cross-page figure problems). */
  extraPngBuffers?: Buffer[];
  page: number;
  /** Optional full list of 1-based page numbers represented by pngBuffer + extraPngBuffers. */
  pages?: number[];
  sourceId: string;
  /** Optional dedicated system prompt sent as a real `role: 'system'` message separate from untrusted user content. */
  systemPrompt?: string;
  prompt?: string;
  signal?: AbortSignal;
}

export interface VisionOcrResponse {
  text: string;
  model: string;
  finishReason?: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCost?: number;
  currency?: Currency;
}

export interface LLMProvider {
  readonly modelName: string;
  completeJson(req: TextCompletionRequest): Promise<TextCompletionResponse>;
}

export interface VLMProvider {
  readonly modelName: string;
  ocrPage(req: VisionOcrRequest): Promise<VisionOcrResponse>;
}
