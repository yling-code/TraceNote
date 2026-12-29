/**
 * Zero-native-dependency bilingual tokenizer & text similarity utilities.
 * Extracts Chinese 2-4 char n-grams (stopword/particle filtered), English words (>=3 chars), and LaTeX macros.
 */

const MASKED_API_KEY_RE = /^(?:\*{4}|.{3}\*{4}.{4})$/;

/** Mask a plaintext API key deterministically for safe display/transport (`****` or `abc****wxyz`). */
export function maskApiKey(key: string): string {
  const s = key.trim();
  return !s ? '' : s.length <= 8 ? '****' : `${s.slice(0, 3)}****${s.slice(-4)}`;
}

/**
 * Precise check matching ONLY the exact output format of `maskApiKey` (`****` or 3 chars + `****` + 4 chars),
 * so a genuine long API key that coincidentally contains `****` is NOT misclassified as a mask placeholder.
 */
export function isMaskedApiKey(raw: string): boolean {
  const s = raw.trim();
  return s.length > 0 && MASKED_API_KEY_RE.test(s);
}

const ZH_STOPWORDS = new Set([
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '这些',
  '那些',
  '一个',
  '一种',
  '可以',
  '就是',
  '因为',
  '所以',
  '如果',
  '但是',
  '然后',
  '或者',
  '以及',
  '非常',
  '大家',
  '同学',
  '老师',
  '这里',
  '那里',
  '什么',
  '怎么',
  '如何',
  '这样',
  '那样',
  '比较',
  '一般',
  '注意',
  '一下',
  '其实',
  '当然',
  '接下来',
  '下面',
  '上面',
  '前面',
  '后面',
  '首先',
  '其次',
  '最后',
  '比如',
  '例如',
  '也就是',
  '换句话',
  '句话说',
  '今天',
  '这节课',
  '课程',
  '内容',
  '问题',
  '部分',
  '时候',
  '地方',
  '方法',
  '情况',
  '条件',
  '结果',
  '过程',
  '已经',
  '需要',
  '进行',
  '通过',
  '关于',
  '对于',
  '根据',
  '不是',
  '没有',
  '非常重',
  '很重要',
  '一定要',
  '请大家',
]);

const ZH_EDGE_PARTICLES = new Set([
  '的',
  '了',
  '与',
  '和',
  '在',
  '是',
  '为',
  '对',
  '把',
  '被',
  '从',
  '到',
  '之',
  '其',
  '及',
  '或',
  '而',
  '则',
  '若',
  '且',
  '但',
  '并',
  '由',
  '按',
  '用',
  '很',
  '都',
  '也',
  '就',
  '再',
  '还',
  '更',
  '最',
  '这',
  '那',
  '该',
  '此',
  '每',
  '各',
  '于',
  '将',
  '以',
  '向',
  '等',
  '个',
  '种',
  '们',
]);

const EN_STOPWORDS = new Set([
  'to',
  'of',
  'in',
  'is',
  'on',
  'at',
  'by',
  'or',
  'as',
  'an',
  'be',
  'do',
  'go',
  'he',
  'if',
  'it',
  'me',
  'my',
  'no',
  'so',
  'up',
  'us',
  'we',
  'am',
  'are',
  'all',
  'any',
  'but',
  'can',
  'did',
  'for',
  'get',
  'got',
  'had',
  'has',
  'her',
  'him',
  'his',
  'how',
  'its',
  'let',
  'may',
  'not',
  'now',
  'off',
  'one',
  'our',
  'out',
  'own',
  'put',
  'run',
  'say',
  'see',
  'she',
  'too',
  'two',
  'use',
  'was',
  'way',
  'who',
  'why',
  'you',
  'yes',
  'yet',
  'the',
  'and',
  'with',
  'that',
  'this',
  'from',
  'have',
  'were',
  'been',
  'into',
  'onto',
  'over',
  'under',
  'about',
  'after',
  'before',
  'below',
  'above',
  'again',
  'being',
  'between',
  'both',
  'each',
  'then',
  'when',
  'where',
  'which',
  'while',
  'what',
  'there',
  'their',
  'they',
  'them',
  'these',
  'those',
  'here',
  'will',
  'would',
  'should',
  'could',
  'also',
  'such',
  'than',
  'more',
  'most',
  'much',
  'must',
  'need',
  'some',
  'only',
  'just',
  'very',
  'well',
  'does',
  'done',
  'make',
  'made',
  'take',
  'took',
  'give',
  'gave',
  'come',
  'came',
  'know',
  'like',
  'many',
  'next',
  'part',
  'same',
  'other',
  'since',
  'still',
  'through',
  'using',
  'first',
  'today',
  'class',
  'okay',
  'chapter',
  'section',
  'page',
  'slide',
  'example',
  'note',
  'notes',
  'formula',
  'theorem',
  'definition',
  'proof',
  'lemma',
  'corollary',
  'lecture',
  'course',
]);

export function extractTokens(text: string): string[] {
  const tokens: string[] = [];

  // 1. LaTeX macros (\nabla, \lambda, etc.)
  for (const m of text.matchAll(/\\[a-zA-Z]{2,}/g)) {
    tokens.push(m[0].toLowerCase());
  }

  // 2. English / alphanumeric words (len >= 3 to avoid 2-char function-word noise)
  for (const m of text.matchAll(/\b[a-zA-Z][a-zA-Z0-9_]{2,}\b/g)) {
    const w = m[0].toLowerCase();
    if (!EN_STOPWORDS.has(w)) tokens.push(w);
  }

  // 3. Chinese runs -> 2, 3, 4-char n-grams (filtered for stopwords & boundary particles)
  for (const m of text.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    const maxN = Math.min(4, run.length);
    for (let n = 2; n <= maxN; n++) {
      for (let i = 0; i <= run.length - n; i++) {
        const gram = run.slice(i, i + n);
        if (ZH_STOPWORDS.has(gram)) continue;
        if (ZH_EDGE_PARTICLES.has(gram[0]!) || ZH_EDGE_PARTICLES.has(gram[gram.length - 1]!)) {
          continue;
        }
        tokens.push(gram);
      }
    }
  }

  return tokens;
}

/** Reduce overlapping n-grams to longest distinct phrases for cleaner AlignmentEvidence display */
export function selectDistinctKeywords(keywords: string[], limit = 8): string[] {
  const unique = [...new Set(keywords)].sort((a, b) => b.length - a.length);
  const chosen: string[] = [];
  for (const kw of unique) {
    if (chosen.some((existing) => existing.includes(kw))) continue;
    chosen.push(kw);
    if (chosen.length >= limit) break;
  }
  return chosen;
}

export function extractChar3Grams(text: string): Set<string> {
  const norm = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const set = new Set<string>();
  if (norm.length < 3) {
    if (norm.length > 0) set.add(norm);
    return set;
  }
  for (let i = 0; i <= norm.length - 3; i++) {
    set.add(norm.slice(i, i + 3));
  }
  return set;
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Fraction of candidate text's 3-grams already covered by reference text */
export function containmentRatio(candidate: string, reference: string): number {
  const candSet = extractChar3Grams(candidate);
  if (candSet.size === 0) return 0;
  const refSet = extractChar3Grams(reference);
  let hit = 0;
  for (const g of candSet) {
    if (refSet.has(g)) hit++;
  }
  return hit / candSet.size;
}

export function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。！？；：“”‘’（）【】《》、,.!?;:'"()[\]{}]/g, '');
}

/**
 * Structure-preserving mathematical normalization for question deduplication:
 * Preserves grouping braces `{}`, parentheses `()`, brackets `[]`, algebraic operators,
 * LaTeX macros, and letter case so distinct formulas like `\frac{1}{23}` vs `\frac{12}{3}`
 * or `f(x)` vs `fx` NEVER collide, while normalizing harmless typography & spacing.
 */
export function normalizeMathPreservingForDedupe(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2212\u2013\u2014\uFF0D]/g, '-')
    .replace(/\\(?:dfrac|tfrac|cfrac)\b/g, '\\frac')
    .replace(/\\(?:quad|qquad)\b/g, '')
    .replace(/\\[,;! ]/g, '')
    .replace(/\s+/g, '')
    .replace(/[，。！？；：“”‘’【】《》、,!?;:'"~`·…]/g, '');
}

/**
 * Math-aware 3-gram extractor: preserves algebraic/calculus symbols (+, -, =, ^, /, <, >, \, digits, letters)
 * so distinct problems like "lim sin(x)/x" and "lim tan(x)/x" or "x+1=0" vs "x-1=0" are not conflated.
 */
export function extractMathAware3Grams(text: string): Set<string> {
  const norm = text
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。！？；：“”‘’【】《》、,.!?;:'"~`·…—]/g, '');
  const set = new Set<string>();
  if (norm.length < 3) {
    if (norm.length > 0) set.add(norm);
    return set;
  }
  for (let i = 0; i <= norm.length - 3; i++) {
    set.add(norm.slice(i, i + 3));
  }
  return set;
}

export function mathAwareContainmentRatio(candidate: string, reference: string): number {
  const candSet = extractMathAware3Grams(candidate);
  if (candSet.size === 0) return 0;
  const refSet = extractMathAware3Grams(reference);
  let hit = 0;
  for (const g of candSet) {
    if (refSet.has(g)) hit++;
  }
  return hit / candSet.size;
}

/** Normalize problem numbering (e.g. "习题 1-24." -> "1-24", "例 1-1" -> "例1-1", "第3题" -> "3"). */
export function normalizeSourceNumber(raw?: string): string {
  if (!raw?.trim()) return '';
  let s = raw
    .trim()
    .replace(/[（(]/g, '(')
    .replace(/[）)]/g, ')')
    .replace(/[–—－]/g, '-')
    .replace(/\s+/g, '');
  s = s.replace(/^(?:习题|练习题?|思考题|自测题|复习题|第)/i, '');
  s = s.replace(/(?:题|[.、．:：])+$/g, '');
  return s.toLowerCase();
}
