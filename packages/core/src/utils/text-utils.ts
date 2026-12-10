/**
 * Zero-native-dependency bilingual tokenizer & text similarity utilities (P1-4 / P1-5).
 * Extracts Chinese 2-4 char n-grams (stopword filtered), English words, and LaTeX macros.
 */

const ZH_STOPWORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '这些', '那些', '一个', '一种', '可以', '就是',
  '因为', '所以', '如果', '但是', '然后', '或者', '以及', '非常', '大家', '同学', '老师',
  '这里', '那里', '什么', '怎么', '如何', '这样', '那样', '比较', '一般', '注意', '一下',
  '其实', '当然', '接下来', '下面', '上面', '前面', '后面', '首先', '其次', '最后', '比如',
  '例如', '也就是', '换句话', '句话说', '今天', '这节课', '课程', '内容', '问题', '部分',
  '时候', '地方', '方法', '情况', '条件', '结果', '过程', '已经', '需要', '进行', '通过',
  '关于', '对于', '根据', '不是', '没有', '非常重', '很重要', '一定要', '请大家',
]);

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were', 'been',
  'into', 'about', 'then', 'when', 'where', 'which', 'what', 'there', 'their', 'here', 'will',
  'would', 'should', 'could', 'also', 'such', 'than', 'more', 'some', 'only', 'just', 'very',
  'chapter', 'section', 'page', 'slide', 'example', 'note', 'notes', 'formula', 'theorem',
]);

export function extractTokens(text: string): string[] {
  const tokens: string[] = [];

  // 1. LaTeX macros (\nabla, \lambda, etc.)
  for (const m of text.matchAll(/\\[a-zA-Z]{2,}/g)) {
    tokens.push(m[0].toLowerCase());
  }

  // 2. English / alphanumeric words (len >= 2)
  for (const m of text.matchAll(/[a-zA-Z][a-zA-Z0-9_]{1,}/g)) {
    const w = m[0].toLowerCase();
    if (!EN_STOPWORDS.has(w)) tokens.push(w);
  }

  // 3. Chinese runs -> 2, 3, 4-char n-grams (captures domain terms like 微分中值定理, 泰勒展开, 特征值)
  for (const m of text.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    const maxN = Math.min(4, run.length);
    for (let n = 2; n <= maxN; n++) {
      for (let i = 0; i <= run.length - n; i++) {
        const gram = run.slice(i, i + n);
        if (!ZH_STOPWORDS.has(gram)) {
          tokens.push(gram);
        }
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
  const norm = text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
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
