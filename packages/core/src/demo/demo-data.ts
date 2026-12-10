import type { BuildPdfInput } from './pdf-builder.js';
import type { LLMChapterOutput } from '../types/schemas.js';

export const DEMO_COURSE_TITLE = '高等数学核心专题：微分中值定理与泰勒展开';
export const DEMO_COURSE_DESC =
  '开箱即用内置示例课（零 API Key 体验）：包含 6 页带书签目录/公式/模拟扫描页的讲义 PDF、14 分钟课堂逐字稿、三层可溯源笔记、12 道配套练习题与 35+ 张 Anki 卡片。';

export const DEMO_PDF_SPEC: BuildPdfInput = {
  title: DEMO_COURSE_TITLE,
  bookmarks: [
    { title: '第一章 微分中值定理与费马引理', page: 1, level: 0 },
    { title: '第二章 洛必达法则与泰勒公式', page: 3, level: 0 },
    { title: '第三章 函数性态分析与综合证明', page: 5, level: 0 },
  ],
  pages: [
    {
      lines: [
        { text: '第一章 微分中值定理与费马引理', size: 16, bold: true },
        { text: '1.1 费马引理（Fermat Lemma）', size: 13, bold: true },
        { text: "若函数 f(x) 在点 x0 处取得极值且可导，则必有 f'(x0) = 0。", size: 11 },
        { text: '1.2 罗尔定理（Rolle Theorem）', size: 13, bold: true },
        {
          text: '设 f(x) 在闭区间 [a, b] 上连续，在开区间 (a, b) 内可导，且 f(a) = f(b)。',
          size: 11,
        },
        { text: "则至少存在一点 xi 属于 (a, b)，使得 f'(xi) = 0。", size: 11 },
        { text: '几何意义：光滑曲线两端等高时，中间必有水平切线。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '1.3 拉格朗日中值定理（Lagrange Mean Value Theorem）', size: 14, bold: true },
        { text: '设 f(x) 在 [a, b] 连续，在 (a, b) 可导，则存在 xi 属于 (a, b) 使：', size: 11 },
        { text: "Formula: (f(b) - f(a)) / (b - a) = f'(xi)", size: 12, bold: true },
        { text: '1.4 柯西中值定理（Cauchy Mean Value Theorem）', size: 14, bold: true },
        {
          text: "设 f(x), g(x) 在 [a, b] 连续，在 (a, b) 可导，且 g'(x) != 0，则存在 xi 满足：",
          size: 11,
        },
        { text: "Formula: (f(b) - f(a)) / (g(b) - g(a)) = f'(xi) / g'(xi)", size: 12, bold: true },
        {
          text: '证明思路：构造辅助函数 phi(x) = f(x) - f(a) - k * (g(x) - g(a)) 应用罗尔定理。',
          size: 11,
        },
      ],
    },
    {
      lines: [
        { text: '第二章 洛必达法则与泰勒公式', size: 16, bold: true },
        { text: "2.1 洛必达法则（L'Hopital Rule）", size: 13, bold: true },
        {
          text: '适用于 0/0 型与 inf/inf 型未定式极限。需验证导数比值极限存在或为无穷。',
          size: 11,
        },
        { text: "lim f(x)/g(x) = lim f'(x)/g'(x) (x -> a)", size: 12, bold: true },
        { text: '2.2 泰勒公式（Taylor Expansion）', size: 13, bold: true },
        { text: '用 n 次多项式 Pn(x) 局部逼近光滑函数 f(x)，余项刻画截断误差。', size: 11 },
        { text: 'f(x) = sum_{k=0}^n f^(k)(x0)/k! * (x - x0)^k + Rn(x)', size: 11 },
      ],
    },
    {
      lines: [
        { text: '2.3 常用麦克劳林展开与余项形式', size: 14, bold: true },
        { text: 'e^x = 1 + x + x^2/2! + x^3/3! + o(x^3)', size: 11 },
        { text: 'sin(x) = x - x^3/3! + x^5/5! + o(x^5)', size: 11 },
        { text: 'cos(x) = 1 - x^2/2! + x^4/4! + o(x^4)', size: 11 },
        { text: 'ln(1+x) = x - x^2/2 + x^3/3 + o(x^3), |x| < 1', size: 11 },
        { text: '拉格朗日余项 Rn(x) = f^(n+1)(theta)/(n+1)! * (x-x0)^(n+1)', size: 11 },
        { text: '佩亚诺余项 Rn(x) = o((x-x0)^n) 用于局部极限计算。', size: 11 },
      ],
      embeddedFormulaImages: 2,
    },
    {
      lines: [
        { text: '第三章 函数性态分析与综合证明', size: 16, bold: true },
        { text: '3.1 单调性与极值判别', size: 13, bold: true },
        {
          text: "在区间内 f'(x) > 0 推得严格单调递增；驻点处用一阶变号或二阶导数 f''(x0) 判定极值。",
          size: 11,
        },
        { text: '3.2 凹凸性与拐点', size: 13, bold: true },
        {
          text: "f''(x) > 0 对应凹函数（下凸），f''(x) < 0 对应凸函数（上凸），二阶导变号点为拐点。",
          size: 11,
        },
        { text: '3.3 不等式证明常用策略', size: 13, bold: true },
        {
          text: '移项构造差函数 h(x) = L(x) - R(x)，结合端点值与导数符号判定不等式方向。',
          size: 11,
        },
      ],
    },
    {
      // Page 6: simulated scanned handout page (0 selectable text + raster image)
      scanned: true,
    },
  ],
};

export const DEMO_TRANSCRIPT_SRT = `1
00:00:05,000 --> 00:00:55,000
大家好，今天讲第一章微分中值定理与费马引理。先看费马引理，驻点是极值点的必要不充分条件，比如 y=x^3 在零点导数为零但不是极值。

2
00:00:56,000 --> 00:02:10,000
接下来是罗尔定理。讲义里写了三个条件：闭区间连续、开区间可导、端点值相等。考试写证明题一定要把这三个条件逐条交代清楚，少写一条闭区间连续阅卷直接扣两分。

3
00:02:11,000 --> 00:03:45,000
重点来了，拉格朗日中值定理和柯西中值定理怎么构造辅助函数？我给大家一个讲义里没写的实用口诀：先移项让右边等于零，再把中值点 xi 改回变量 x，最后积分还原原函数！

4
00:03:46,000 --> 00:04:50,000
例如证明 f'(xi) + f(xi) = 0，直接乘以积分因子 e^x，马上看出辅助函数就是 e^x f(x)，这就是拉格朗日与罗尔结合的高频套路。

5
00:05:10,000 --> 00:06:30,000
下面进入第二章洛必达法则与泰勒公式。洛必达法则处理 0/0 和无穷比无穷非常顺手，但千万注意它的前提：求导后的比值极限必须存在或者为无穷大。

6
00:06:31,000 --> 00:08:05,000
讲义没单独标出的避坑提醒：遇到 x + sin(x) 比上 x 这类含震荡项的极限，盲目用洛必达会导致极限不存在，此时不能反推原极限不存在，应该直接拆项约分！

7
00:08:06,000 --> 00:09:40,000
再看泰勒公式和麦克劳林展开。很多同学问极限题泰勒到底展开到第几阶？记住课堂口诀「上下同阶、相减不消」：分母是 x^3，分子所有项就统一展开到 x^3 阶，防止低阶抵消后精度不够。

8
00:09:41,000 --> 00:10:55,000
佩亚诺余项适合算极限，拉格朗日余项适合做不等式证明和误差估计，两种余项各司其职，不要混用。

9
00:11:10,000 --> 00:12:45,000
最后看第三章函数性态分析与综合证明。单调性、极值、凹凸性与拐点是考研解答题压轴常客，判别拐点既要看二阶导为零或不存在，更要检查左右二阶导确实变号。

10
00:12:46,000 --> 00:14:20,000
压轴不等式证明有个讲义没总结的实战策略：优先把区间端点和特殊点（如 0、1）代入原不等式找紧界，如果涉及二阶导数信息，果断在端点处用带拉格朗日余项的泰勒展开，往往三步出答案。
`;

export const DEMO_CHAPTER_OUTPUTS: Record<string, LLMChapterOutput> = {
  ch_01: {
    summary: {
      overview:
        '本章建立微分学核心桥梁：由局部极值的费马引理出发，经罗尔定理导出拉格朗日与柯西中值定理，将函数区间增量与导数严格联系起来。',
      keyTakeaways: [
        {
          text: "费马引理：可导极值点必为驻点（$f'(x_0)=0$），但驻点未必是极值点（如 $y=x^3$）。",
          refs: ['P1', 'T001'],
        },
        {
          text: '罗尔定理三条件缺一不可：闭区间 $[a,b]$ 连续、开区间 $(a,b)$ 可导、$f(a)=f(b)$。',
          refs: ['P1', 'T002'],
        },
        {
          text: '拉格朗日中值定理反映平均变化率等于某内点瞬时变化率，是单调性与不等式证明的基石。',
          refs: ['P2'],
        },
        {
          text: "柯西中值定理推广了拉格朗日定理，要求分母导数 $g'(x) \\neq 0$，是洛必达法则的理论基础。",
          refs: ['P2'],
        },
      ],
      examFocus: [
        {
          text: '存在性证明题核心在于构造满足 $F(a)=F(b)$ 的辅助函数并逐条核验定理条件。',
          refs: ['P2', 'T002'],
        },
        {
          text: "含 $f'(\\xi)+\\lambda f(\\xi)=0$ 结构优先考虑乘以指数积分因子 $e^{\\lambda x}$。",
          refs: ['T004'],
        },
      ],
    },
    formulas: [
      {
        name: '拉格朗日中值公式',
        latex: "\\frac{f(b)-f(a)}{b-a} = f'(\\xi), \\quad \\xi \\in (a,b)",
        variables: 'a, b 为区间端点，\\xi 为区间内至少存在的一点',
        conditions: 'f 在 [a,b] 连续，在 (a,b) 可导',
        refs: ['P2'],
      },
      {
        name: '柯西中值公式',
        latex: "\\frac{f(b)-f(a)}{g(b)-g(a)} = \\frac{f'(\\xi)}{g'(\\xi)}, \\quad \\xi \\in (a,b)",
        variables: 'f, g 为同区间函数，\\xi \\in (a,b)',
        conditions: "f, g 在 [a,b] 连续、(a,b) 可导，且 g'(x) \\neq 0",
        refs: ['P2'],
      },
    ],
    full: {
      concepts: [
        {
          title: '四大中值定理的递进链条',
          explanation:
            '费马引理刻画局部极值点导数为零；罗尔定理利用最值定理与费马引理保证等高端点间存在水平切线；拉格朗日与柯西定理通过线性组合把一般端点差化归为罗尔定理。',
          refs: ['P1', 'P2'],
        },
        {
          title: '几何意义对比',
          explanation:
            '罗尔定理对应水平切线；拉格朗日定理对应与割线平行的切线；柯西定理对应参数曲线 $(g(t), f(t))$ 上与弦平行的切向量。',
          refs: ['P1', 'P2'],
        },
      ],
      derivations: [
        {
          title: '柯西中值定理的辅助函数推导',
          steps: [
            "由 $g'(x) \\neq 0$ 及罗尔定理反证可知 $g(b) \\neq g(a)$。",
            '令常数 $k = \\frac{f(b)-f(a)}{g(b)-g(a)}$，构造辅助函数 $\\varphi(x) = f(x) - f(a) - k(g(x) - g(a))$。',
            "检验得 $\\varphi(a) = \\varphi(b) = 0$，且 $\\varphi$ 满足闭连续开可导，由罗尔定理存在 $\\xi \\in (a,b)$ 使 $\\varphi'(\\xi) = f'(\\xi) - k g'(\\xi) = 0$，即得证。",
          ],
          refs: ['P2'],
        },
      ],
      examples: [
        {
          title: '指数因子构造辅助函数证明',
          problem:
            "设 $f(x)$ 在 $[0,1]$ 连续、$(0,1)$ 可导，且 $f(0)=0, f(1)=0$，证明存在 $\\xi \\in (0,1)$ 使 $f'(\\xi)+f(\\xi)=0$。",
          solution:
            "构造 $F(x)=e^x f(x)$，显然 $F(x)$ 在 $[0,1]$ 连续、$(0,1)$ 可导且 $F(0)=F(1)=0$。由罗尔定理存在 $\\xi \\in (0,1)$ 使 $F'(\\xi)=e^\\xi(f'(\\xi)+f(\\xi))=0$，约去 $e^\\xi>0$ 即得证。",
          refs: ['P1', 'T004'],
        },
      ],
      pitfalls: [
        {
          text: "证明题漏写「闭区间连续」或直接假设分母 $g(b)-g(a) \\neq 0$ 而不说明由 $g'(x)\\neq 0$ 推出，极易丢步骤分。",
          refs: ['P1', 'P2', 'T002'],
        },
        {
          text: "误把费马引理当充要条件：$f'(x_0)=0$ 不能直接推出 $x_0$ 是极值点。",
          refs: ['P1', 'T001'],
        },
      ],
    },
    supplements: [
      {
        title: '辅助函数构造「三步还原口诀」',
        content:
          '课堂额外传授了一套逆推口诀：先把待证等式移项使右端为零，再把中值点 $\\xi$ 替换为自变量 $x$，最后通过积分因子或直接不定积分还原出原函数作为辅助函数。',
        refs: ['T003', 'T004'],
      },
    ],
    questions: [
      {
        type: 'choice',
        difficulty: 'easy',
        stem: '下列关于罗尔定理成立条件的说法，哪一项是正确的？',
        options: [
          'A. 只需在开区间 (a,b) 内连续且 f(a)=f(b)',
          'B. 需在闭区间 [a,b] 连续、开区间 (a,b) 可导且 f(a)=f(b)',
          'C. 只需在闭区间 [a,b] 可导，无需端点值相等',
          'D. 只要 f(x) 是初等函数就一定成立',
        ],
        answer: 'B',
        explanation: '罗尔定理要求闭区间连续、开区间可导、两端点函数值相等，三条件缺一不可。',
        refs: ['P1', 'T002'],
      },
      {
        type: 'fill_blank',
        difficulty: 'medium',
        stem: "要证明存在 $\\xi \\in (a,b)$ 满足 $f'(\\xi)+f(\\xi)=0$，最常用的辅助函数是 $F(x)=$ ______。",
        answer: '$e^x f(x)$',
        explanation: "求导得 $F'(x)=e^x(f'(x)+f(x))$，乘以积分因子 $e^x$ 可直接套用罗尔定理。",
        refs: ['T004'],
      },
      {
        type: 'short_answer',
        difficulty: 'medium',
        stem: '为什么说费马引理只是可导函数取得极值的必要条件而非充分条件？请举反例说明。',
        answer:
          "导数为零仅表示切线水平，函数在该点可能穿过切线而非取得极值；反例 $f(x)=x^3$ 在 $x=0$ 处 $f'(0)=0$，但单调递增无极值。",
        explanation: '极值点还需一阶导数在左右变号（或二阶导数非零）。',
        refs: ['P1', 'T001'],
      },
      {
        type: 'calculation',
        difficulty: 'hard',
        stem: '利用拉格朗日中值定理证明：对任意 $x > 0$，有 $\\frac{x}{1+x} < \\ln(1+x) < x$。',
        answer:
          '对 $f(t)=\\ln(1+t)$ 在 $[0,x]$ 应用拉格朗日中值定理得 $\\ln(1+x)=\\frac{x}{1+\\xi}$，$\\xi\\in(0,x)$；由 $1 < 1+\\xi < 1+x$ 取倒数乘以 $x>0$ 即得证。',
        explanation: '利用区间 $(0,x)$ 内中值点 $\\xi$ 的严格界对导数 $\\frac{1}{1+\\xi}$ 放缩。',
        refs: ['P2'],
      },
    ],
  },
  ch_02: {
    summary: {
      overview:
        '本章系统讲解未定式求极限的利器洛必达法则，以及用多项式局部逼近函数的泰勒公式与五大常见麦克劳林展开。',
      keyTakeaways: [
        {
          text: '洛必达法则适用于 $0/0$ 和 $\\infty/\\infty$ 型未定式，但必须确保求导后的比值极限存在或为无穷大。',
          refs: ['P3', 'T005'],
        },
        {
          text: '泰勒公式通过 $n$ 次多项式加余项逼近函数：算极限用佩亚诺余项 $o((x-x_0)^n)$，做证明/误差估计用拉格朗日余项。',
          refs: ['P3', 'P4', 'T008'],
        },
        { text: '必须熟记 $e^x, \\sin x, \\cos x, \\ln(1+x)$ 的低阶麦克劳林展开。', refs: ['P4'] },
      ],
      examFocus: [
        {
          text: '含震荡因子（如 $\\sin x$）的极限慎用洛必达，求导后极限不存在不能否定原极限存在。',
          refs: ['T006'],
        },
        { text: '泰勒展开算极限遵循「上下同阶、相减不消」定阶原则。', refs: ['T007'] },
      ],
    },
    formulas: [
      {
        name: '洛必达法则核心公式',
        latex: "\\lim_{x \\to a} \\frac{f(x)}{g(x)} = \\lim_{x \\to a} \\frac{f'(x)}{g'(x)}",
        variables: "f, g 在 a 去心邻域可导且 g'(x) \\neq 0",
        conditions: '0/0 或 \\infty/\\infty 型，且右端极限存在或为无穷大',
        refs: ['P3'],
      },
      {
        name: '带拉格朗日余项的泰勒公式',
        latex:
          'f(x) = \\sum_{k=0}^{n} \\frac{f^{(k)}(x_0)}{k!}(x-x_0)^k + \\frac{f^{(n+1)}(\\theta)}{(n+1)!}(x-x_0)^{n+1}',
        variables: '\\theta 严格介于 x_0 与 x 之间',
        conditions: 'f 在含 x_0 区间内具有 n+1 阶导数',
        refs: ['P3', 'P4'],
      },
      {
        name: '常见麦克劳林展开（sin x 与 ln(1+x)）',
        latex:
          '\\sin x = x - \\frac{x^3}{6} + o(x^3), \\quad \\ln(1+x) = x - \\frac{x^2}{2} + \\frac{x^3}{3} + o(x^3)',
        variables: 'x \\to 0 时的无穷小量展开',
        conditions: '局部极限计算（佩亚诺余项）',
        refs: ['P4'],
      },
    ],
    full: {
      concepts: [
        {
          title: '佩亚诺余项 vs 拉格朗日余项分工',
          explanation:
            '佩亚诺余项 $o((x-x_0)^n)$ 仅刻画定性阶数，最适合 $x\\to x_0$ 的极限与等价无穷小替换；拉格朗日余项给出定量显式表达式，适合证明不等式与估计数值截断误差。',
          refs: ['P4', 'T008'],
        },
        {
          title: '洛必达法则失效场景',
          explanation:
            '当分子分母含 $\\sin x$ 或 $\\cos x$ 震荡项且 $x\\to\\infty$ 时，求导后极限震荡不存在，但原极限可能存在，应先化简、拆项或改用夹逼准则。',
          refs: ['P3', 'T006'],
        },
      ],
      derivations: [
        {
          title: '泰勒展开求 0/0 型极限的标准流程',
          steps: [
            '识别分母主部阶数 $m$（如分母为 $x^3$ 则 $m=3$）。',
            '将分子中各项函数统一展开至 $x^m$ 阶（若有相减抵消则向后多展一阶）。',
            '合并同类项并消去高阶无穷小 $o(x^m)$，读取 $x^m$ 系数比值即得极限。',
          ],
          refs: ['P4', 'T007'],
        },
      ],
      examples: [
        {
          title: '泰勒展开计算高阶 0/0 极限',
          problem: '求极限 $\\lim_{x\\to 0} \\frac{x - \\sin x}{x^3}$。',
          solution:
            '分母为 $x^3$，将 $\\sin x$ 展开至 3 阶：$\\sin x = x - \\frac{x^3}{6} + o(x^3)$。代入得 $\\lim_{x\\to 0}\\frac{x^3/6 + o(x^3)}{x^3} = \\frac{1}{6}$。',
          refs: ['P4', 'T007'],
        },
      ],
      pitfalls: [
        {
          text: '使用洛必达法则未先化简非零因子，导致求导越算越繁甚至循环。',
          refs: ['P3', 'T005'],
        },
        {
          text: '加减项中直接套用一阶等价无穷小替换导致主部消去出错，应统一改用泰勒展开。',
          refs: ['P4', 'T007'],
        },
      ],
    },
    supplements: [
      {
        title: '洛必达震荡失效避坑与泰勒「上下同阶」口诀',
        content:
          '讲师专门提醒两项实战铁律：① 遇到 $(x+\\sin x)/x$ 含震荡项切忌盲目洛必达，应先拆项约分；② 泰勒定阶遵循「上下同阶、相减不消」，避免低阶项相消后精度丢失。',
        refs: ['T006', 'T007'],
      },
    ],
    questions: [
      {
        type: 'choice',
        difficulty: 'medium',
        stem: '求极限 $\\lim_{x\\to \\infty} \\frac{x + \\sin x}{x}$ 时，为什么不能用洛必达法则得出「原极限不存在」？',
        options: [
          'A. 因为它不是未定式',
          'B. 洛必达法则仅在导数比极限存在或为无穷时有效，导数比震荡不能否定原极限存在',
          'C. 因为 sin(x) 不可导',
          'D. 因为分母导数为 0',
        ],
        answer: 'B',
        explanation:
          '直接拆项得 $1 + \\frac{\\sin x}{x} \\to 1$；洛必达求导后得 $1+\\cos x$ 震荡，不满足洛必达条件。',
        refs: ['P3', 'T006'],
      },
      {
        type: 'fill_blank',
        difficulty: 'easy',
        stem: '当 $x\\to 0$ 时，带佩亚诺余项的 $\\cos x$ 展开至 4 阶为 $\\cos x =$ ______ $+ o(x^4)$。',
        answer: '$1 - \\frac{x^2}{2} + \\frac{x^4}{24}$',
        explanation:
          '熟记麦克劳林展开 $\\cos x = 1 - \\frac{x^2}{2!} + \\frac{x^4}{4!} + o(x^4)$。',
        refs: ['P4'],
      },
      {
        type: 'short_answer',
        difficulty: 'medium',
        stem: '简述佩亚诺余项与拉格朗日余项在应用场景上的核心区别。',
        answer:
          '佩亚诺余项只提供局部阶数信息，适合求极限；拉格朗日余项提供显式中值表达式，适合不等式证明与误差上界估计。',
        explanation: '两种余项分别服务于定性阶数分析与定量放缩证明。',
        refs: ['P4', 'T008'],
      },
      {
        type: 'calculation',
        difficulty: 'hard',
        stem: '利用泰勒展开求极限 $\\lim_{x\\to 0} \\frac{\\ln(1+x) - x + \\frac{1}{2}x^2}{x^3}$。',
        answer: '$\\frac{1}{3}$',
        explanation:
          '展开 $\\ln(1+x) = x - \\frac{x^2}{2} + \\frac{x^3}{3} + o(x^3)$，代入化简得 $\\lim_{x\\to 0}\\frac{x^3/3 + o(x^3)}{x^3}=\\frac{1}{3}$。',
        refs: ['P4', 'T007'],
      },
    ],
  },
  ch_03: {
    summary: {
      overview:
        '本章将一阶与二阶导数应用于函数单调性、极值、凹凸性与拐点判别，并归纳差函数法等考研不等式综合证明框架（注：第 6 页为扫描页，纯文本模式下已标注降级提示）。',
      keyTakeaways: [
        {
          text: '一阶导数符号决定单调性与极值，二阶导数符号决定凹凸性与拐点。',
          refs: ['P5', 'T009'],
        },
        {
          text: "拐点判定不能只看 $f''(x_0)=0$，必须验证 $f''(x)$ 在 $x_0$ 两侧严格变号。",
          refs: ['P5', 'T009'],
        },
        {
          text: '不等式证明常用移项构造差函数 $h(x)=L(x)-R(x)$，结合端点值与导数单调性收口。',
          refs: ['P5'],
        },
      ],
      examFocus: [
        {
          text: '二阶导数为零的点（如 $y=x^4$ 在 $x=0$）不一定是拐点，必须检查左右变号。',
          refs: ['P5', 'T009'],
        },
        {
          text: '涉及二阶导数上界的不等式优先在端点处展开带拉格朗日余项的泰勒公式。',
          refs: ['T010'],
        },
      ],
    },
    formulas: [
      {
        name: '极值与凹凸性二阶导数判别',
        latex:
          "f'(x_0)=0 \\land f''(x_0)>0 \\implies \\text{极小值}; \\quad f''(x)>0 \\implies \\text{区间下凸（凹函数）}",
        variables: "x_0 为驻点，f''(x) 为二阶导数",
        conditions: '函数在邻域或区间内二阶可导',
        refs: ['P5'],
      },
    ],
    full: {
      concepts: [
        {
          title: '单调性、极值与拐点判别体系',
          explanation:
            "一阶导 $f'(x)>0$ 推出严格递增；驻点或不可导点左右 $f'$ 变号为极值点；二阶导 $f''(x)$ 符号决定曲线凹凸方向，且仅当二阶导左右变号时才构成拐点。",
          refs: ['P5', 'T009'],
        },
        {
          title: '差函数法证明不等式',
          explanation:
            "将待证不等式 $L(x) \\ge R(x)$ 改写为 $h(x)=L(x)-R(x) \\ge 0$，计算端点 $h(a)$ 并利用 $h'(x)$ 或 $h''(x)$ 的定号性完成单调推演。",
          refs: ['P5'],
        },
      ],
      derivations: [
        {
          title: '差函数法证明 $e^x \\ge 1 + x$ 推导',
          steps: [
            "构造差函数 $h(x) = e^x - 1 - x$，求导得 $h'(x) = e^x - 1$。",
            "当 $x > 0$ 时 $h'(x) > 0$ 单调递增；当 $x < 0$ 时 $h'(x) < 0$ 单调递减。",
            '故 $x=0$ 为全局唯一极小值点，从而 $h(x) \\ge h(0) = 0$，即 $e^x \\ge 1+x$。',
          ],
          refs: ['P5'],
        },
      ],
      examples: [
        {
          title: '区间端点二阶泰勒不等式证明',
          problem:
            "设 $f(x)$ 在 $[0,1]$ 二阶可导，$|f''(x)| \\le M$ 且 $f(0)=f(1)=0$，试说明如何估计区间内 $|f(x)|$。",
          solution:
            "在区间内任取 $x_0$，将 $f(0)$ 与 $f(1)$ 分别在 $x_0$ 处作一阶带拉格朗日余项的泰勒展开并消去 $f'(x_0)$，即可利用 $|f''(\\theta)| \\le M$ 给出上界。",
          refs: ['P5', 'T010'],
        },
      ],
      pitfalls: [
        { text: "把 $f''(x_0)=0$ 直接写成拐点而未检验左右二阶导变号。", refs: ['P5', 'T009'] },
        {
          text: '第 6 页扫描页在纯文本模式下未识别，请配置 VLM 后补充查看该页手写习题推导。',
          refs: ['P6'],
        },
      ],
    },
    supplements: [
      {
        title: '压轴不等式「端点探界 + 泰勒三步法」',
        content:
          '课堂压轴策略：拿到含二阶导条件的不等式证明，先代入 0、1 等端点摸清等号成立处，再于端点处直接写拉格朗日余项泰勒展开，通常三步即可收口。',
        refs: ['T010'],
      },
    ],
    questions: [
      {
        type: 'choice',
        difficulty: 'easy',
        stem: "函数 $f(x)$ 在点 $x_0$ 处满足 $f''(x_0)=0$，则点 $(x_0, f(x_0))$ 一定是曲线的拐点吗？",
        options: [
          'A. 一定是拐点',
          "B. 不一定，还需检查 f''(x) 在 x0 左右两侧是否变号",
          'C. 一定不是拐点',
          "D. 只要 f'(x0)=0 就一定是拐点",
        ],
        answer: 'B',
        explanation: '例如 $f(x)=x^4$ 在 $x=0$ 处二阶导为零，但两侧二阶导恒正不变号，故不是拐点。',
        refs: ['P5', 'T009'],
      },
      {
        type: 'fill_blank',
        difficulty: 'easy',
        stem: "若函数在区间内恒有 $f''(x) > 0$，则曲线在该区间上是______（凹函数/下凸）。",
        answer: '下凸',
        explanation: '二阶导大于零表明切线斜率递增，曲线向上弯曲（下凸 / 凹函数）。',
        refs: ['P5'],
      },
      {
        type: 'short_answer',
        difficulty: 'medium',
        stem: "当不等式证明题目给出二阶导数有界条件 $|f''(x)| \\le M$ 时，为什么优先考虑泰勒展开而不是单纯求一阶导？",
        answer:
          '带拉格朗日余项的泰勒展开能直接把函数值、一阶导与二阶导放进同一等式，通过端点组合消去未知的一阶导从而直接利用二阶导上界。',
        explanation: '这是考研压轴证明的高频结构化技巧。',
        refs: ['T010'],
      },
      {
        type: 'calculation',
        difficulty: 'medium',
        stem: '用差函数法证明：当 $x > 0$ 时，$\\sin x < x$。',
        answer:
          "令 $h(x)=x-\\sin x$，则 $h(0)=0$ 且 $h'(x)=1-\\cos x \\ge 0$（仅在离散点取 0），故 $h(x)$ 在 $(0,+\\infty)$ 严格递增，得 $h(x) > h(0) = 0$。",
        explanation: '构造差函数并利用导数非负（仅离散点为零）推出严格单调性。',
        refs: ['P5'],
      },
    ],
  },
};
