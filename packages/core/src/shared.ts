/**
 * Browser-safe entrypoint (@course-notes/core/shared).
 * MUST NEVER import Node built-ins (fs, path, crypto, child_process, etc.).
 */
export * from './types/constants.js';
export * from './types/schemas.js';
export * from './utils/chapter-groups.js';
export * from './utils/citation-format.js';
export * from './utils/course-search.js';
export * from './utils/csv.js';
export * from './utils/diagram-utils.js';
export * from './utils/exam-engine.js';
export * from './utils/json-repair.js';
export * from './utils/markdown-export.js';
export * from './utils/quiz-utils.js';
export * from './utils/spaced-repetition.js';
export * from './utils/study-analytics.js';
export * from './utils/text-utils.js';
export * from './utils/update-checker.js';
export * from './utils/xlsx.js';
