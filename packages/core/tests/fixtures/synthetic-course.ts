import { buildSyntheticPdf, type PdfPageSpec } from '../../src/demo/pdf-builder.js';

/**
 * Programmatically generates lightweight synthetic fixtures (ZERO large binaries in Git):
 * - 20-page PDF with 6 chapters via /Outlines bookmarks, math formulas, formula-dense page (p12),
 *   and 2 real raster scanned pages (p16, p20).
 * - 30-minute timestamped SRT transcript covering all 6 topics + oral additions not in slides.
 * - Off-topic negative transcript for falsifiable cross-modal alignment drop verification.
 */
export function createSynthetic20PagePdf(): Buffer {
  const pages: PdfPageSpec[] = [
    // Chapter 1: 极限与连续 (p1-p3)
    {
      lines: [
        { text: '第一章 数列极限与函数连续性', size: 16, bold: true },
        { text: '1.1 数列极限的 epsilon-N 定义与唯一性、有界性、保号性。', size: 11 },
        { text: '若 lim a_n = A，则对任意 epsilon > 0 存在 N 使 |a_n - A| < epsilon。', size: 11 },
        {
          text: '夹逼准则（Squeeze Theorem）：若 x_n <= y_n <= z_n 且两端极限同为 A，则 lim y_n = A。',
          size: 11,
        },
      ],
    },
    {
      lines: [
        { text: '1.2 两个重要极限与无穷小阶的比较', size: 14, bold: true },
        { text: 'lim (sin(x) / x) = 1 (x -> 0); lim (1 + 1/x)^x = e (x -> inf)', size: 11 },
        { text: '单调有界准则：单调递增且有上界的数列必收敛。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '1.3 闭区间上连续函数的性质与间断点分类', size: 14, bold: true },
        {
          text: '第一类间断点含可去间断点与跳跃间断点；第二类含无穷间断点与震荡间断点。',
          size: 11,
        },
        { text: '零点定理与介值定理保证闭区间连续函数取遍端点间一切中间值。', size: 11 },
      ],
    },

    // Chapter 2: 导数与微分中值定理 (p4-p7)
    {
      lines: [
        { text: '第二章 导数、微分与中值定理', size: 16, bold: true },
        { text: '2.1 导数定义与可导必连续关系', size: 13, bold: true },
        { text: "f'(x0) = lim (f(x0 + h) - f(x0)) / h (h -> 0)，导数刻画瞬时变化率。", size: 11 },
        { text: '链式求导法则、隐函数求导与参数方程二阶导数公式。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '2.2 费马引理与罗尔定理', size: 14, bold: true },
        {
          text: "罗尔定理要求闭区间连续、开区间可导且 f(a) = f(b)，则存在 xi 使 f'(xi) = 0。",
          size: 11,
        },
        { text: "拉格朗日中值定理：(f(b) - f(a)) / (b - a) = f'(xi)。", size: 11 },
      ],
    },
    {
      lines: [
        { text: '2.3 柯西中值定理与辅助函数构造', size: 14, bold: true },
        { text: "(f(b) - f(a)) / (g(b) - g(a)) = f'(xi) / g'(xi)，前提 g'(x) != 0。", size: 11 },
        { text: '利用辅助函数 phi(x) 将一般中值问题化归为罗尔定理求解。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '2.4 单调性、极值与曲线凹凸性判别', size: 14, bold: true },
        { text: '一阶导数变号判定极值点，二阶导数变号判定曲线拐点。', size: 11 },
        { text: '渐近线分水平渐近线、铅直渐近线与斜渐近线三类。', size: 11 },
      ],
    },

    // Chapter 3: 洛必达法则与泰勒公式 (p8-p10)
    {
      lines: [
        { text: '第三章 洛必达法则与泰勒展开', size: 16, bold: true },
        { text: '3.1 洛必达法则处理 0/0 与 inf/inf 未定式极限', size: 13, bold: true },
        { text: "lim f(x)/g(x) = lim f'(x)/g'(x)，需核对导数比极限存在或为无穷。", size: 11 },
      ],
    },
    {
      lines: [
        { text: '3.2 泰勒公式与麦克劳林展开', size: 14, bold: true },
        { text: 'e^x = 1 + x + x^2/2! + o(x^2); sin(x) = x - x^3/6 + o(x^3)', size: 11 },
        { text: 'cos(x) = 1 - x^2/2 + x^4/24 + o(x^4); ln(1+x) = x - x^2/2 + o(x^2)', size: 11 },
      ],
    },
    {
      lines: [
        { text: '3.3 佩亚诺余项与拉格朗日余项对比', size: 14, bold: true },
        {
          text: '佩亚诺余项 o((x-x0)^n) 用于局部极限计算，拉格朗日余项用于不等式与误差界估计。',
          size: 11,
        },
        { text: 'Rn(x) = f^(n+1)(theta) / (n+1)! * (x - x0)^(n+1)。', size: 11 },
      ],
    },

    // Chapter 4: 不定积分与换元分部法 (p11-p13, with formula-dense page p12)
    {
      lines: [
        { text: '第四章 不定积分与积分计算技巧', size: 16, bold: true },
        { text: '4.1 原函数存在定理与基本积分表', size: 13, bold: true },
        { text: '连续函数必有原函数，不定积分记为 F(x) + C。', size: 11 },
      ],
    },
    {
      // Page 12: Formula-dense page (multiple embedded formula boxes + formula expressions)
      lines: [
        { text: '4.2 第一类凑微分换元法与第二类三角代换', size: 14, bold: true },
        { text: "Formula: int f(g(x)) g'(x) dx = F(g(x)) + C", size: 11 },
        { text: 'Formula: int u dv = u*v - int v du; sin(x)^2 + cos(x)^2 = 1', size: 11 },
        { text: 'sqrt(a^2 - x^2) -> x = a*sin(t); sqrt(a^2 + x^2) -> x = a*tan(t)', size: 11 },
      ],
      embeddedFormulaImages: 3,
    },
    {
      lines: [
        { text: '4.3 有理函数部分分式分解与分部积分法', size: 14, bold: true },
        { text: '反对幂指三优先级口诀决定分部积分中 u 与 dv 的选取。', size: 11 },
        { text: '真分式按分母不可约因式拆分为标准一次项与二次项积分。', size: 11 },
      ],
    },

    // Chapter 5: 定积分与反常积分 (p14-p17, with scanned page p16)
    {
      lines: [
        { text: '第五章 定积分与牛顿莱布尼茨公式', size: 16, bold: true },
        { text: '5.1 黎曼和定义与可积充分条件', size: 13, bold: true },
        { text: '闭区间连续函数或有界且只有有限个间断点的函数必定黎曼可积。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '5.2 变上限积分求导与牛顿莱布尼茨公式', size: 14, bold: true },
        { text: 'd/dx int_a^x f(t) dt = f(x); int_a^b f(x) dx = F(b) - F(a)', size: 11 },
        { text: '对称区间奇偶性简化：奇函数积分为零，偶函数为半区间两倍。', size: 11 },
      ],
    },
    {
      // Page 16: Simulated scanned image-only page!
      scanned: true,
    },
    {
      lines: [
        { text: '5.4 反常积分收敛判别与几何应用', size: 14, bold: true },
        { text: '无穷区间 p 积分 int_1^inf dx/x^p 在 p > 1 时收敛，p <= 1 时发散。', size: 11 },
        { text: '定积分可计算平面曲边梯形面积、旋转体体积与光滑曲线弧长。', size: 11 },
      ],
    },

    // Chapter 6: 常微分方程与无穷级数 (p18-p20, with scanned page p20)
    {
      lines: [
        { text: '第六章 常微分方程与无穷级数', size: 16, bold: true },
        { text: '6.1 可分离变量方程、齐次方程与一阶线性微分方程', size: 13, bold: true },
        { text: '一阶线性通解公式：y = e^(-int P dx) * (int Q e^(int P dx) dx + C)。', size: 11 },
      ],
    },
    {
      lines: [
        { text: '6.2 二阶常系数线性微分方程与特征方程', size: 14, bold: true },
        { text: '特征方程 r^2 + p*r + q = 0 按判别式 delta > 0, = 0, < 0 写出通解。', size: 11 },
        { text: '正项级数比值审敛法、根值审敛法与交错级数莱布尼茨判别法。', size: 11 },
      ],
    },
    {
      // Page 20: Second simulated scanned image-only page!
      scanned: true,
    },
  ];

  return buildSyntheticPdf({
    title: '高等数学核心精讲（20页合成讲义）',
    bookmarks: [
      { title: '第一章 数列极限与函数连续性', page: 1, level: 0 },
      { title: '第二章 导数、微分与中值定理', page: 4, level: 0 },
      { title: '第三章 洛必达法则与泰勒展开', page: 8, level: 0 },
      { title: '第四章 不定积分与积分计算技巧', page: 11, level: 0 },
      { title: '第五章 定积分与牛顿莱布尼茨公式', page: 14, level: 0 },
      { title: '第六章 常微分方程与无穷级数', page: 18, level: 0 },
    ],
    pages,
  });
}

export function createSynthetic30MinTranscriptSrt(): string {
  const cues: Array<[string, string, string]> = [
    [
      '00:00:05,000',
      '00:01:20,000',
      '各位同学欢迎来到高等数学精讲，今天先从第一章数列极限与函数连续性开始。数列极限的核心是 epsilon-N 定义、唯一性和保号性。',
    ],
    [
      '00:01:21,000',
      '00:02:45,000',
      '做数列极限证明题，夹逼准则和单调有界准则最常考。我补一个考场实战判断：遇到连加求和先看夹逼，遇到递推公式优先单调有界。',
    ],
    [
      '00:02:46,000',
      '00:04:10,000',
      '函数连续性方面，间断点分类每年必考选择题，记住左右极限都存在属于第一类间断点，只要有一侧不存在就是第二类间断点。',
    ],
    [
      '00:04:11,000',
      '00:05:05,000',
      '闭区间上零点定理与介值定理经常作为压轴题第一步，先找端点异号再用零点定理锁定根的存在。',
    ],

    [
      '00:05:15,000',
      '00:06:50,000',
      '好，进入第二章导数、微分与中值定理。导数定义刻画瞬时变化率，注意可导必连续但连续未必可导，绝对值函数在零点就是经典反例。',
    ],
    [
      '00:06:51,000',
      '00:08:25,000',
      '费马引理、罗尔定理、拉格朗日中值定理和柯西中值定理是一条完整脉络。这里给一个课堂独家辅助函数构造口诀：移项置零、换回变量、积分还原。',
    ],
    [
      '00:08:26,000',
      '00:09:50,000',
      '单调性、极值与曲线凹凸性判别时，拐点必须验证二阶导数左右变号，只写二阶导为零会丢一半分数。',
    ],

    [
      '00:10:05,000',
      '00:11:40,000',
      '接下来第三章洛必达法则与泰勒展开。洛必达法则解 0/0 与无穷比无穷虽然快，但碰到震荡函数求导后极限不存在时千万别误判原极限不存在。',
    ],
    [
      '00:11:41,000',
      '00:13:20,000',
      '麦克劳林展开背熟四个就够用大半壁江山，课堂实战定阶原则叫「上下同阶、相减不消」，分母三次就把分子各项统一展开到三次。',
    ],
    [
      '00:13:21,000',
      '00:14:55,000',
      '佩亚诺余项专门算局部极限，拉格朗日余项专门证不等式与估计误差上界，两种余项各管一摊。',
    ],

    [
      '00:15:10,000',
      '00:16:55,000',
      '下面来到第四章不定积分与积分计算技巧。连续函数必有原函数，别忘了不定积分结果末尾一定要加任意常数 C，考研阅卷忘写 C 直接扣分。',
    ],
    [
      '00:16:56,000',
      '00:18:35,000',
      '第一类凑微分换元法和第二类三角代换要熟练切换，看到根号下平方差优先画直角三角形做回代，绝不会弄错三角函数符号。',
    ],
    [
      '00:18:36,000',
      '00:20:05,000',
      '分部积分法的反对幂指三优先级口诀决定了谁当 u 谁凑进 dv，循环分部积分记得把同型积分移回左边合并求解。',
    ],

    [
      '00:20:20,000',
      '00:22:00,000',
      '第五章定积分与牛顿莱布尼茨公式。黎曼和定义常用来把求和极限转化为定积分，先提取 1/n 再认出 i/n 对应的自变量 x。',
    ],
    [
      '00:22:01,000',
      '00:23:45,000',
      '变上限积分求导和牛顿莱布尼茨公式是核心计算工具，遇到对称区间先看奇偶性，奇函数直接写零能省掉大量计算。',
    ],
    [
      '00:23:46,000',
      '00:25:15,000',
      '反常积分收敛判别记住无穷区间 p 积分大于一收敛，瑕积分恰好相反是小于一收敛，考场用比较判别法对照 p 积分最快。',
    ],

    [
      '00:25:30,000',
      '00:27:15,000',
      '最后一章第六章常微分方程与无穷级数。可分离变量、齐次方程和一阶线性微分方程通解公式要练成肌肉记忆，积分因子法比死背公式更不容易算错符号。',
    ],
    [
      '00:27:16,000',
      '00:28:50,000',
      '二阶常系数线性微分方程先写特征方程求根，共轭复根对应指数乘以正余弦，重根记得补乘 x。',
    ],
    [
      '00:28:51,000',
      '00:30:10,000',
      '正项级数优先用比值审敛法和根值审敛法，交错级数看莱布尼茨判别法；考前刷题先检查通项极限是否为零，不为零直接判发散。',
    ],
  ];

  return cues
    .map(([start, end, text], idx) => `${idx + 1}\n${start} --> ${end}\n${text}`)
    .join('\n\n');
}

export function createOffTopicTranscriptSrt(): string {
  return `1
00:00:01,000 --> 00:01:10,000
今天我们来聊聊精品咖啡的手冲水温与浅度烘焙工艺，埃塞俄比亚耶加雪菲豆子适合九十二度水流缓慢焖蒸。

2
00:01:11,000 --> 00:02:30,000
接下来介绍一下法压壶和摩卡壶在研磨粗细上的差异，细粉过多会导致过度萃取产生苦涩杂味。

3
00:02:31,000 --> 00:03:50,000
最后顺带提一下中世纪威尼斯玻璃吹制工坊与文艺复兴油画颜料研磨的历史趣闻。
`;
}

export const SAMPLE_FEISHU_PASTED_TRANSCRIPT = `讲师 00:00:08
大家好，今天我们快速复习一下拉格朗日中值定理的证明步骤。

讲师 00:01:25
构造辅助函数时先把中值点改回变量 x，再积分还原原函数。

[00:03:10]
课后请把教材第 2 页的例题独立推导一遍。
`;
