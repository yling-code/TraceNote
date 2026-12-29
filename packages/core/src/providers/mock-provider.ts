import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  LLMProvider,
  TextCompletionRequest,
  TextCompletionResponse,
  VLMProvider,
  VisionOcrRequest,
  VisionOcrResponse,
} from './types.js';

export interface MockCallLedgerEntry {
  at: string;
  pid: number;
  kind: 'llm' | 'vlm';
  unitKey: string;
  courseId?: string;
  chapterId?: string;
  page?: number;
}
export interface MockProviderOptions {
  ledgerPath?: string;
  delayMs?: number;
}

function parseSnippets(prompt: string): Map<string, string> {
  const m = new Map<string, string>();
  let currentRef: string | null = null;
  let currentLines: string[] = [];
  const flush = () => {
    if (currentRef) m.set(currentRef, currentLines.join('\n').trim());
    currentRef = null;
    currentLines = [];
  };
  for (const line of prompt.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('## ')) {
      flush();
      continue;
    }
    const hit = /^\[([PT§][^\]\s]+)(?:\s+[^\]]+)?\]\s*(.*)$/.exec(trimmed);
    if (hit) {
      flush();
      currentRef = hit[1]!;
      if (hit[2]?.trim()) currentLines.push(hit[2].trim());
    } else if (currentRef && trimmed) {
      currentLines.push(trimmed);
    }
  }
  flush();
  return m;
}

function parseMockExerciseBatch(
  prompt: string,
  pdfRefs: string[],
  chapterTitle: string,
  solveMode?: 'extract_only' | 'solve_all',
): Record<string, unknown> {
  const isExtractOnly = solveMode === 'extract_only';
  const snippets = parseSnippets(prompt);
  const questions: Array<Record<string, unknown>> = [];
  const answerEntries: Array<Record<string, unknown>> = [];
  const isAnswerPrompt = prompt.includes('集中参考答案页');

  for (const ref of pdfRefs) {
    const text = snippets.get(ref) ?? '';
    if (!text || text.startsWith('[无文本层')) continue;
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const pageIsAnswer =
      isAnswerPrompt ||
      lines.some((l) => /^(?:部分)?(?:习题)?(?:参考答案|答案与提示|Answer\s*Key)/i.test(l));

    if (pageIsAnswer) {
      for (const line of lines) {
        const am = /^(?:习题\s*)?(\d+(?:[-–—.]\d+)?)\s*[.、．:：)）]\s*(.+)$/.exec(line);
        if (am) {
          answerEntries.push({
            sourceNumber: am[1]!,
            answer: am[2]!.trim(),
            refs: [ref],
          });
        }
      }
      continue;
    }

    let curNum = '';
    let curStem = '';
    let curOptions: string[] = [];
    let curAns = '';
    let curExp = '';

    const flushProblem = () => {
      if (!curStem) return;
      const isChoice = curOptions.length >= 2;
      const hasOriginalAnswer = Boolean(curAns);
      questions.push({
        sourceNumber: curNum || undefined,
        answerInferred: isExtractOnly ? false : !hasOriginalAnswer,
        type: isChoice
          ? 'choice'
          : /证明|求|计算|极限|积分|导数|方程/.test(curStem)
            ? 'calculation'
            : 'short_answer',
        difficulty:
          questions.length % 3 === 0 ? 'easy' : questions.length % 3 === 1 ? 'medium' : 'hard',
        stem: curStem,
        options: isChoice ? curOptions : undefined,
        answer: hasOriginalAnswer
          ? curAns
          : isExtractOnly
            ? ''
            : isChoice
              ? 'B'
              : `依据「${chapterTitle}」标准解法求得结果（模型解答）。`,
        explanation: curExp
          ? curExp
          : isExtractOnly
            ? ''
            : `针对 ${curNum || '本题'} 结合原文 ${ref} 逐步代入定理与公式求解验证。`,
        refs: [ref],
      });
      curNum = '';
      curStem = '';
      curOptions = [];
      curAns = '';
      curExp = '';
    };

    for (const line of lines) {
      if (/^(?:习题\s*[一二三四五六七八九十0-9]*|课后习题|练习题|总复习题)\s*$/.test(line)) {
        continue;
      }
      const probMatch =
        /^(?:(习题\s*\d+(?:[-–—.]\d+)?|例\s*\d+[-–—.]\d+)\s*[.、．:：)）]?\s*|(\d{1,3})\s*[.、．)）](?!\d)\s*)(.+)$/.exec(
          line,
        );
      if (probMatch) {
        flushProblem();
        curNum = (probMatch[1] ?? probMatch[2] ?? '').replace(/\s+/g, '');
        curStem = probMatch[3]!.trim();
        continue;
      }
      if (/^[A-D]\s*[.、．)）]/.test(line)) {
        const inlineOpts = line
          .split(/(?=[A-D]\s*[.、．)）])/)
          .map((s) => s.trim())
          .filter(Boolean);
        curOptions.push(...inlineOpts);
        continue;
      }
      const ansMatch = /^(?:【?\s*(?:答|答案|参考答案)\s*】?\s*[:：]|Answer\s*[:.])\s*(.+)$/i.exec(
        line,
      );
      if (ansMatch) {
        curAns = ansMatch[1]!.trim();
        continue;
      }
      const expMatch = /^(?:【?\s*(?:解|解析|证明|证)\s*】?\s*[:：]|Solution\s*[:.])\s*(.+)$/i.exec(
        line,
      );
      if (expMatch) {
        curExp = curExp ? `${curExp}\n${expMatch[1]!.trim()}` : expMatch[1]!.trim();
        if (!curAns) curAns = expMatch[1]!.trim();
        continue;
      }
      if (curStem) {
        curStem = `${curStem} ${line}`;
      }
    }
    flushProblem();
  }

  return {
    questions,
    answerEntries,
    questionTypes: questions.length ? [`${chapterTitle}计算与证明`, `${chapterTitle}概念辨析`] : [],
    pitfalls: pdfRefs[0]
      ? [
          {
            text: `拆题易错点：处理「${chapterTitle}」原题时注意检验区间边界与定义域条件。`,
            refs: [pdfRefs[0]],
          },
        ]
      : [],
    formulas: [],
  };
}

function buildExtraMockQuestions(params: {
  chapterTitle: string;
  count: number;
  offset: number;
  rA: string[];
  rB: string[];
}): Array<Record<string, unknown>> {
  const topics = [
    '边界连续性反例检验',
    '辅助函数逆向构造',
    '高阶余项精度定阶',
    '参数方程隐函数求导',
    '分段函数可导性判定',
    '积分上下限变元求导',
    '极值与拐点变号核验',
    '不等式端点紧界估计',
    '渐近线与单调区间划分',
    '级数收敛半径与端点检验',
    '一阶线性积分因子求解',
    '对称区间奇偶性简化',
  ];
  const types: Array<'choice' | 'fill_blank' | 'short_answer' | 'calculation'> = [
    'choice',
    'fill_blank',
    'short_answer',
    'calculation',
  ];
  const diffs: Array<'easy' | 'medium' | 'hard'> = ['easy', 'medium', 'hard'];
  const out: Array<Record<string, unknown>> = [];

  for (let i = 0; i < params.count; i++) {
    const seq = params.offset + i + 1;
    const topic = topics[(seq - 1) % topics.length]!;
    const type = types[i % types.length]!;
    const refs = i % 2 === 0 ? params.rA : params.rB;
    if (type === 'choice') {
      out.push({
        type,
        difficulty: diffs[i % diffs.length],
        stem: `[拓展 #${seq}] 在「${params.chapterTitle}」的「${topic}」场景下，下列哪项判定最严谨？`,
        options: [
          `A. 忽略边界直接套用结论（#${seq}）`,
          `B. 先验证前提条件再结合「${topic}」分步推演`,
          `C. 仅凭单一特例反推普遍成立`,
          `D. 无需检验定义域与连续性`,
        ],
        answer: 'B',
        explanation: `结合「${params.chapterTitle}」中「${topic}」的严格充要条件可排除错误选项。`,
        refs,
      });
    } else if (type === 'fill_blank') {
      out.push({
        type,
        difficulty: diffs[i % diffs.length],
        stem: `[拓展 #${seq}] 处理「${params.chapterTitle}」中「${topic}」问题时，核心化归步骤是先确定______。`,
        answer: `${topic}前提与主部阶数`,
        explanation: `围绕「${topic}」明确条件后再代入标准公式。`,
        refs,
      });
    } else if (type === 'short_answer') {
      out.push({
        type,
        difficulty: diffs[i % diffs.length],
        stem: `[拓展 #${seq}] 简述「${params.chapterTitle}」中「${topic}」的典型失分陷阱与规避思路。`,
        answer: `在「${topic}」中须逐条写明前提、端点符号及例外情形。`,
        explanation: `规范书写「${topic}」每步依据可避免步骤分丢失。`,
        refs,
      });
    } else {
      out.push({
        type,
        difficulty: diffs[i % diffs.length],
        stem: `[拓展 #${seq}] 设参数 $k=${seq}$，结合「${params.chapterTitle}」的「${topic}」推导表达式 $I_${seq}(x)=x^${(seq % 4) + 1}+${seq}x$ 的关键性质。`,
        answer: `$I_${seq}'(x)=${(seq % 4) + 1}x^${seq % 4}+${seq}$`,
        explanation: `对 $I_${seq}(x)$ 应用「${topic}」逐项求导并检验端点单调性。`,
        refs,
      });
    }
  }
  return out;
}

export class MockProvider implements LLMProvider, VLMProvider {
  readonly modelName = 'mock-course-notes-v1';
  constructor(private readonly options: MockProviderOptions = {}) {}

  private async logCall(entry: MockCallLedgerEntry): Promise<void> {
    if (!this.options.ledgerPath) return;
    await fs.mkdir(path.dirname(this.options.ledgerPath), { recursive: true });
    await fs.appendFile(this.options.ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
  }

  private async waitDelay(signal?: AbortSignal): Promise<void> {
    const ms = this.options.delayMs ?? 0;
    if (ms <= 0) return;
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        reject(new Error('Aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async completeJson(req: TextCompletionRequest): Promise<TextCompletionResponse> {
    await this.waitDelay(req.signal);
    const meta = req.meta;
    const chapterId = meta?.chapterId ?? 'ch_01';
    const t = meta?.chapterTitle ?? '核心专题';
    const ref1 = meta?.pdfRefs[0] ?? meta?.transcriptRefs[0] ?? meta?.textRefs[0] ?? '';
    const ref2 = meta?.pdfRefs[1] ?? meta?.transcriptRefs[1] ?? meta?.textRefs[1] ?? ref1;
    const oralRef = meta?.transcriptRefs[0] ?? meta?.textRefs[0];
    const rA = ref1 ? [ref1] : [];
    const rB = ref2 ? [ref2] : rA;

    await this.logCall({
      at: new Date().toISOString(),
      pid: process.pid,
      kind: 'llm',
      unitKey: meta?.unitKey ?? `chapter:${chapterId}`,
      courseId: meta?.courseId,
      chapterId,
    });

    if (meta?.taskKind === 'exercise_batch') {
      const payload = parseMockExerciseBatch(
        req.userPrompt,
        meta.pdfRefs,
        t,
        meta.exerciseSolveMode,
      );
      const content = JSON.stringify(payload);
      return {
        content,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: Math.ceil(req.userPrompt.length / 1.6),
        outputTokens: Math.ceil(content.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }

    if (meta?.taskKind === 'solve_question') {
      const includeDiagram = !req.userPrompt.includes('不要输出 diagram');
      const payload: Record<string, unknown> = {
        answer: `模拟文本求解答案（${t}）：$y = x^2 + 1$`,
        explanation: `步骤 1：根据「${t}」题干条件列出关系式。\n步骤 2：化简求解并核验边界条件。`,
      };
      if (includeDiagram) {
        payload.diagram = {
          kind: 'mermaid',
          code: 'flowchart LR\n  A[审题列式] --> B[代数化简] --> C[核验边界]',
          caption: '解题推导链路',
        };
      }
      const content = JSON.stringify(payload);
      return {
        content,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: Math.ceil(req.userPrompt.length / 1.6),
        outputTokens: Math.ceil(content.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }

    if (meta?.taskKind === 'question_tutor') {
      const xmlMatch = /<student_question>\s*([\s\S]*?)\s*<\/student_question>/.exec(
        req.userPrompt,
      );
      const mdMatch = /##\s*学生本轮追问\s*\n([\s\S]+)$/.exec(req.userPrompt);
      const followUp = (xmlMatch?.[1] ?? mdMatch?.[1] ?? '本题关键步骤').trim().slice(0, 80);
      const reply = [
        `针对你在「${t}」本题中的追问（${followUp}），我们按当前解析的核心步骤拆解如下：`,
        '',
        '1. **核对已知前提**：保持当前有效参考答案不变，先确认题干给出的区间与边界条件。',
        "2. **关键推导依据**：利用核心关系式 $\\frac{d}{dx}f(x)=f'(x)$ 逐步化简中间项，避免漏掉符号或系数。",
        '3. **结论复核**：将结果代回原式检验即可确认无推导矛盾。',
      ].join('\n');
      return {
        content: reply,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: Math.ceil(req.userPrompt.length / 1.6),
        outputTokens: Math.ceil(reply.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }

    if (meta?.taskKind === 'answer_key_extract') {
      const lines = req.userPrompt
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const entries: Array<Record<string, unknown>> = [];
      for (const line of lines) {
        const m = /^(?:(?:习题|练习题?)\s*)?(\d+(?:[-–—.]\d+)?)\s*[.、．:：)）]\s*(.+)$/.exec(line);
        if (m) {
          entries.push({
            sourceNumber: m[1]!,
            answer: m[2]!.trim(),
            explanation: `参考答案解析：${m[2]!.trim()}`,
          });
        }
      }
      const content = JSON.stringify({ entries });
      return {
        content,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: Math.ceil(req.userPrompt.length / 1.6),
        outputTokens: Math.ceil(content.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }

    if (meta?.taskKind === 'question_variant') {
      const count = meta.targetQuestionCount ?? 2;
      const offset = meta.existingStemCount ?? 0;
      const qType =
        meta.sourceQuestionType === 'choice' ||
        meta.sourceQuestionType === 'fill_blank' ||
        meta.sourceQuestionType === 'short_answer' ||
        meta.sourceQuestionType === 'calculation'
          ? meta.sourceQuestionType
          : 'calculation';
      const diff =
        meta.sourceQuestionDifficulty === 'easy' ||
        meta.sourceQuestionDifficulty === 'medium' ||
        meta.sourceQuestionDifficulty === 'hard'
          ? meta.sourceQuestionDifficulty
          : 'medium';
      const variants: Array<Record<string, unknown>> = [];
      for (let i = 0; i < count; i++) {
        const seq = offset + i + 1;
        const a = seq + 2;
        const b = seq * 2 + 1;
        const refs = i % 2 === 0 ? rA : rB;
        if (qType === 'choice') {
          variants.push({
            type: 'choice',
            difficulty: diff,
            stem: `[同考点变式 #${seq}] 在「${t}」核心定理应用中，若区间改取 $[0, ${a}]$ 且参数 $k=${b}$，下列哪项判定仍严格成立？`,
            options: [
              `A. 无需检验区间 $[0, ${a}]$ 端点连续性即可直接套用`,
              `B. 需先验证闭区间 $[0, ${a}]$ 连续与开区间可导后再代入 $k=${b}$ 推演`,
              `C. 仅当 $k=0$ 时才存在中间点`,
              `D. 端点导数值必须互为相反数`,
            ],
            answer: 'B',
            explanation: `本题保留原题核心考点，将区间与参数替换为 $[0, ${a}]$ 与 $k=${b}$，严格核对定理前提即可选 B。`,
            refs,
          });
        } else if (qType === 'fill_blank') {
          variants.push({
            type: 'fill_blank',
            difficulty: diff,
            stem: `[同考点变式 #${seq}] 已知「${t}」模型参数 $a=${a}, b=${b}$，其变换后的关键系数等于______。`,
            answer: `${a + b}`,
            explanation: `沿用原题化归方法，将新数值 $a=${a}, b=${b}$ 代入关系式即得 ${a + b}。`,
            refs,
          });
        } else if (qType === 'short_answer') {
          variants.push({
            type: 'short_answer',
            difficulty: diff,
            stem: `[同考点变式 #${seq}] 针对「${t}」中的情形 $k=${a}$，请说明当边界条件变为 $[1, ${b}]$ 时核心定理的使用前提与易错处。`,
            answer: `在 $[1, ${b}]$ 上仍须逐条核验连续性、可导性及参数 $k=${a}$ 不令分母为零。`,
            explanation: `紧扣原题核心考点，替换区间 $[1, ${b}]$ 与参数 $k=${a}$ 复述充要判定步骤。`,
            refs,
          });
        } else {
          variants.push({
            type: 'calculation',
            difficulty: diff,
            stem: `[同考点变式 #${seq}] 设 $f_${seq}(x) = ${a}x^2 + ${b}x$，结合「${t}」核心方法求其在区间 $[0, ${a}]$ 上的关键结果。`,
            answer: `$f_${seq}'(x) = ${2 * a}x + ${b}$`,
            explanation: `沿用原题同套解法，对 $f_${seq}(x)$ 逐项求导得 ${2 * a}x + ${b} 并代入边界核验。`,
            refs,
          });
        }
      }
      const content = JSON.stringify({ questions: variants });
      return {
        content,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: Math.ceil(req.userPrompt.length / 1.6),
        outputTokens: Math.ceil(content.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }

    if (meta?.taskKind === 'more_questions') {
      const count = meta.targetQuestionCount ?? 5;
      const offset = meta.existingStemCount ?? 0;
      const payload = {
        questions: buildExtraMockQuestions({ chapterTitle: t, count, offset, rA, rB }),
      };
      const content = JSON.stringify(payload);
      return {
        content,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: Math.ceil(req.userPrompt.length / 1.6),
        outputTokens: Math.ceil(content.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }

    const snippets = parseSnippets(req.userPrompt);
    const pText = (ref1 && snippets.get(ref1)) || t;
    const oText = (oralRef && snippets.get(oralRef)) || '';

    const baseQuestions: Array<Record<string, unknown>> = [
      {
        type: 'choice',
        difficulty: 'easy',
        stem: `关于「${t}」的必要前提条件，下列哪项表述最准确？`,
        options: [
          'A. 仅端点有定义',
          'B. 需同时满足连续性与可导性条件',
          'C. 仅要求单调',
          'D. 无需区分开闭区间',
        ],
        answer: 'B',
        explanation: `依据「${t}」核心定理前提条件。`,
        refs: rA,
      },
      {
        type: 'fill_blank',
        difficulty: 'medium',
        stem: `在「${t}」证明中，通常构造两端点值相等的______以化归为基本定理。`,
        answer: '辅助函数',
        explanation: '构造辅助函数是中值类证明通法。',
        refs: rA,
      },
      {
        type: 'short_answer',
        difficulty: 'medium',
        stem: `简述「${t}」核心公式的几何意义及最易忽略条件。`,
        answer: '平均变化率等于某内点瞬时变化率；最易忽略闭区间连续与分母非零。',
        explanation: '结合定义与易错点完整作答。',
        refs: rB,
      },
      {
        type: 'calculation',
        difficulty: 'hard',
        stem: `结合「${t}」核心公式写出高阶误差项 $R_n(x)$ 的上界估计。`,
        answer: '$|R_n(x)| \\le \\frac{M}{(n+1)!}|x-x_0|^{n+1}$',
        explanation: '对 $(n+1)$ 阶导数取区间上确界 $M$ 即得。',
        refs: rB,
      },
    ];

    const targetQ = meta?.targetQuestionCount ?? 4;
    if (targetQ > baseQuestions.length) {
      baseQuestions.push(
        ...buildExtraMockQuestions({
          chapterTitle: t,
          count: targetQ - baseQuestions.length,
          offset: baseQuestions.length,
          rA,
          rB,
        }),
      );
    }

    const payload = {
      summary: {
        overview: `本章系统梳理「${t}」的核心定义、判定条件、关键公式与解题路径。`,
        keyTakeaways: [
          {
            text: `核心前提：掌握「${t}」成立的连续性/可导性条件（依据：${pText.slice(0, 32)}）。`,
            refs: rA,
          },
          { text: `结构转化：通过构造辅助函数或标准形式将命题化归为「${t}」基本结论。`, refs: rB },
          { text: `高阶应用：结合边界估计与余项分析判断收敛性与误差上界。`, refs: rA },
        ],
        examFocus: [
          { text: `高频考点：存在性证明与边界条件检验是「${t}」核心得分点。`, refs: rA },
          { text: `易失分环节：忽略开闭区间差异或分母不为零假设。`, refs: rB },
        ],
      },
      formulas: [
        {
          name: `${t} 核心恒等式`,
          latex: "\\frac{f(b)-f(a)}{b-a} = f'(\\xi), \\quad \\xi \\in (a,b)",
          variables: 'a,b 为端点，\\xi 为中值点',
          conditions: '[a,b] 连续、(a,b) 可导',
          refs: rA,
        },
        {
          name: `${t} 展开与误差估计`,
          latex: 'R_n(x) = \\frac{f^{(n+1)}(\\theta)}{(n+1)!}(x-x_0)^{n+1}',
          variables: '\\theta 介于 x_0 与 x 之间',
          conditions: '具有 n+1 阶导数',
          refs: rB,
        },
      ],
      full: {
        concepts: [
          {
            title: `${t} 的定义与几何意义`,
            explanation: `从局部变化率与整体增量出发，建立「${t}」分析框架。`,
            refs: rA,
          },
          {
            title: `${t} 的判定与推广形式`,
            explanation: `对比基本形式与参数化推广条件下的等价表述。`,
            refs: rB,
          },
        ],
        derivations: [
          {
            title: `${t} 核心结论推导`,
            steps: [
              '检验闭区间连续与开区间可导。',
              '构造辅助函数 $\\varphi(x)$ 使端点值相等。',
              "应用驻点定理得 $\\varphi'(\\xi)=0$ 整理即证。",
            ],
            refs: rA,
          },
        ],
        examples: [
          {
            title: `${t} 经典例题`,
            problem: `设函数满足「${t}」条件，证明区间内存在满足导数关系的点 $\\xi$。`,
            solution: '构造两端点相等的辅助函数并应用核心定理代入化简即可得证。',
            refs: rB,
          },
        ],
        pitfalls: [
          { text: `易错点 1：在「${t}」证明中漏写闭区间连续性验证会丢步分。`, refs: rA },
          { text: `易错点 2：套用公式前未核对分母导数非零及余项适用范围。`, refs: rB },
        ],
      },
      supplements:
        meta?.hasAlignment && oralRef
          ? [
              {
                title: `${t} · 课堂口头应试策略`,
                content: `讲师额外强调考场审题与逆向构造口诀：先验条件再代入，避免丢步分。线索：${oText.slice(0, 44)}`,
                refs: [oralRef],
              },
            ]
          : [],
      questions: baseQuestions,
    };

    const content = JSON.stringify(payload);
    return {
      content,
      model: this.modelName,
      finishReason: 'stop',
      inputTokens: Math.ceil(req.userPrompt.length / 1.6),
      outputTokens: Math.ceil(content.length / 1.6),
      estimatedCost: 0,
      currency: 'CNY',
    };
  }

  async ocrPage(req: VisionOcrRequest): Promise<VisionOcrResponse> {
    await this.waitDelay(req.signal);
    await this.logCall({
      at: new Date().toISOString(),
      pid: process.pid,
      kind: 'vlm',
      unitKey: `vlm:${req.sourceId}:p${req.page}`,
      page: req.page,
    });
    if (req.prompt?.includes('单题看图追问')) {
      const pageLabel =
        req.pages && req.pages.length > 1 ? `p.${req.pages.join(', p.')}` : `p.${req.page}`;
      const text = [
        `结合原书页面截图（${pageLabel}）中的图示与标注，针对你的追问分步说明：`,
        '',
        '1. **读图定位**：原书图示给出的结构参数与当前有效解析一致，无需推翻官方结论。',
        '2. **公式对应**：结合图中标注可得关键关系 $$y = f(x) + C$$，注意坐标方向与边界标号。',
      ].join('\n');
      return {
        text,
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: 1200 * (1 + (req.extraPngBuffers?.length ?? 0)),
        outputTokens: Math.ceil(text.length / 1.6),
        estimatedCost: 0,
        currency: 'CNY',
      };
    }
    if (req.prompt?.includes('单题看图求解')) {
      const pageLabel =
        req.pages && req.pages.length > 1 ? `p.${req.pages.join(', p.')}` : `p.${req.page}`;
      const payload = {
        answer: `模拟看图求解答案（原书 ${pageLabel}）：$G(s)=\\frac{K}{s(s+1)}$`,
        explanation: `结合原书第 ${req.pages?.join('、') ?? req.page} 页插图读取拓扑/坐标参数并逐步化简求解。`,
        diagram: {
          kind: 'mermaid',
          code: 'flowchart LR\n  R[输入] --> G[前向通道] --> C[输出]',
          caption: '原图结构复述',
        },
      };
      return {
        text: JSON.stringify(payload),
        model: this.modelName,
        finishReason: 'stop',
        inputTokens: 1200 * (1 + (req.extraPngBuffers?.length ?? 0)),
        outputTokens: 160,
        estimatedCost: 0,
        currency: 'CNY',
      };
    }
    return {
      text: `[VLM 识图 p${req.page}] 扫描页公式识别：$$\\int_a^b f'(x)\\,dx = f(b) - f(a)$$，验证区间连续与可积性。`,
      model: this.modelName,
      finishReason: 'stop',
      inputTokens: 1000,
      outputTokens: 80,
      estimatedCost: 0,
      currency: 'CNY',
    };
  }
}
