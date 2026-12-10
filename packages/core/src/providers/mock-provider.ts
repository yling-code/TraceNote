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
  for (const line of prompt.split(/\r?\n/)) {
    const hit = /^\[([PT§][^\]\s]+)(?:\s+[^\]]+)?\]\s*(.+)$/.exec(line.trim());
    if (hit) m.set(hit[1]!, hit[2]!.trim());
  }
  return m;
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
    const rA = ref1 ? [ref1] : [],
      rB = ref2 ? [ref2] : rA;

    await this.logCall({
      at: new Date().toISOString(),
      pid: process.pid,
      kind: 'llm',
      unitKey: `chapter:${chapterId}`,
      courseId: meta?.courseId,
      chapterId,
    });

    const snippets = parseSnippets(req.userPrompt);
    const pText = (ref1 && snippets.get(ref1)) || t;
    const oText = (oralRef && snippets.get(oralRef)) || '';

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
      questions: [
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
      ],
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
    return {
      text: `[VLM 识图 p${req.page}] 扫描页公式识别：$$\\int_a^b f'(x)\\,dx = f(b) - f(a)$$，验证区间连续与可积性。`,
      model: this.modelName,
      inputTokens: 1000,
      outputTokens: 80,
    };
  }
}
