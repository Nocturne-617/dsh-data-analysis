/**
 * 统计检验与分布函数。
 *
 * 设计原则：这里只接收数字数组，不碰列名/行结构，方便单测；
 * 列解析放在 compute.js 的 runQuery 里。所有 p 值都算双尾。
 */

// ---------- 基础 ----------

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length

function variance(xs) {
  if (xs.length < 2) return 0
  const m = mean(xs)
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)
}

const sd = (xs) => Math.sqrt(variance(xs))

function sorted(xs) {
  return [...xs].sort((a, b) => a - b)
}

function quantile(xs, q) {
  const s = sorted(xs)
  if (!s.length) return null
  const pos = (s.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  const a = s[base]
  const b = s[Math.min(base + 1, s.length - 1)]
  return a + (b - a) * rest
}

const median = (xs) => quantile(xs, 0.5)

function rank(xs) {
  const order = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0])
  const ranks = new Array(xs.length)
  let i = 0
  while (i < order.length) {
    let j = i
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1
    const avg = (i + j) / 2 + 1
    for (let k = i; k <= j; k += 1) ranks[order[k][1]] = avg
    i = j + 1
  }
  return ranks
}

function tieCorrection(xs) {
  const counts = new Map()
  for (const x of xs) counts.set(x, (counts.get(x) || 0) + 1)
  let sum = 0
  for (const c of counts.values()) sum += c ** 3 - c
  return sum
}

const round = (n, digits = 6) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10 ** digits) / 10 ** digits)

// 小 p 值不要被四舍五入成 0，保留 3 位有效数字
export function roundP(p) {
  if (p === null || p === undefined || !Number.isFinite(p)) return null
  const v = Math.min(1, Math.max(0, p))
  return v < 1e-4 ? Number(v.toPrecision(3)) : round(v, 4)
}

// ---------- 分布函数 ----------

function logGamma(x) {
  const g = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7,
  ]
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x)
  let z = x - 1
  let a = 0.99999999999980993
  const t = z + 7.5
  for (let i = 0; i < g.length; i += 1) a += g[i] / (z + i + 1)
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a)
}

function betacf(a, b, x) {
  const MAXIT = 300
  const EPS = 3e-12
  const FPMIN = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= MAXIT; m += 1) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  return h
}

/** 正则化不完全贝塔函数 I_x(a,b) */
function betai(a, b, x) {
  if (!(x > 0)) return 0
  if (x >= 1) return 1
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a
  return 1 - (bt * betacf(b, a, 1 - x)) / b
}

/** t 分布双尾 p 值 */
export function tTwoSidedP(t, df) {
  if (!Number.isFinite(t) || !(df > 0)) return null
  return betai(df / 2, 0.5, df / (df + t * t))
}

/** t 分布双尾临界值，二分求解，够用且稳定 */
export function tCritical(alpha, df) {
  let lo = 0
  let hi = 400
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2
    const p = tTwoSidedP(mid, df)
    if (p > alpha) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** F 分布上尾 p 值：P(F > f) = I_{df2/(df2+df1·f)}(df2/2, df1/2) */
export function fUpperP(F, df1, df2) {
  if (!(F >= 0) || !(df1 > 0) || !(df2 > 0)) return null
  if (F === 0) return 1
  return betai(df2 / 2, df1 / 2, df2 / (df2 + df1 * F))
}

function gammaincLower(a, x) {
  if (!(x > 0)) return 0
  const EPS = 1e-12
  if (x < a + 1) {
    let ap = a
    let sum = 1 / a
    let del = sum
    for (let n = 0; n < 300; n += 1) {
      ap += 1
      del *= x / ap
      sum += del
      if (Math.abs(del) < Math.abs(sum) * EPS) break
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a))
  }
  const FPMIN = 1e-300
  let b = x + 1 - a
  let c = 1 / FPMIN
  let d = 1 / b
  let h = d
  for (let i = 1; i <= 300; i += 1) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = b + an / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h
}

/** 卡方分布上尾 p 值 */
export function chi2UpperP(chi2, df) {
  if (!(chi2 >= 0) || !(df > 0)) return null
  return Math.min(1, Math.max(0, 1 - gammaincLower(df / 2, chi2 / 2)))
}

/** 标准正态 CDF，A&S 26.2.17，绝对误差 < 1e-7 */
export function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2)
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return z > 0 ? 1 - p : p
}

// ---------- 检验 ----------

function describe(xs) {
  return {
    n: xs.length,
    mean: round(mean(xs)),
    sd: round(sd(xs)),
    median: round(median(xs)),
    min: round(Math.min(...xs)),
    max: round(Math.max(...xs)),
  }
}

function ciAround(estimate, se, alpha, df) {
  if (df === null || df === undefined) {
    const z = 1.959963984540054
    return { low: round(estimate - z * se), high: round(estimate + z * se) }
  }
  const crit = tCritical(alpha, df)
  return { low: round(estimate - crit * se), high: round(estimate + crit * se) }
}

/** 独立样本 t 检验；默认 Welch，equalVar=true 用 Student */
export function tTest(a, b, opts = {}) {
  const alpha = opts.alpha || 0.05
  const equalVar = opts.equalVar === true
  const n1 = a.length
  const n2 = b.length
  if (n1 < 2 || n2 < 2) throw new Error('每组至少需要 2 个有效观测（当前 ' + n1 + ' / ' + n2 + '）')
  const m1 = mean(a)
  const m2 = mean(b)
  const v1 = variance(a)
  const v2 = variance(b)
  const diff = m1 - m2
  let se
  let df
  if (equalVar) {
    const pooled = ((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2)
    se = Math.sqrt(pooled * (1 / n1 + 1 / n2))
    df = n1 + n2 - 2
  } else {
    se = Math.sqrt(v1 / n1 + v2 / n2)
    const num = (v1 / n1 + v2 / n2) ** 2
    const den = (v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1)
    df = den > 0 ? num / den : n1 + n2 - 2
  }
  if (!(se > 0)) throw new Error('两组方差均为 0，无法计算 t 统计量')
  const t = diff / se
  const pooledSd = Math.sqrt(((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2))
  const d = pooledSd > 0 ? diff / pooledSd : null
  const g = d === null ? null : d * (1 - 3 / (4 * (n1 + n2) - 9))
  return {
    method: equalVar ? 'Student t 检验（等方差）' : 'Welch t 检验（不等方差）',
    n1, n2, mean1: round(m1), mean2: round(m2), sd1: round(Math.sqrt(v1)), sd2: round(Math.sqrt(v2)),
    meanDiff: round(diff),
    diffCI: ciAround(diff, se, alpha, df),
    ciLevel: Math.round((1 - alpha) * 100),
    t: round(t, 4), df: round(df, 3), p: roundP(tTwoSidedP(t, df)),
    effect: { name: "Cohen's d", value: round(d, 4), hedgesG: round(g, 4) },
    direction: diff > 0 ? '第一组更大' : diff < 0 ? '第二组更大' : '无差异',
  }
}

/** 配对样本 t 检验 */
export function pairedTTest(a, b, opts = {}) {
  const alpha = opts.alpha || 0.05
  if (a.length !== b.length) throw new Error('配对检验要求两列长度一致')
  const diffs = a.map((v, i) => v - b[i])
  const n = diffs.length
  if (n < 3) throw new Error('配对样本不足（n=' + n + '）')
  const md = mean(diffs)
  const sdd = sd(diffs)
  if (!(sdd > 0)) throw new Error('差值方差为 0，无法计算 t 统计量')
  const se = sdd / Math.sqrt(n)
  const t = md / se
  const df = n - 1
  return {
    method: '配对样本 t 检验',
    n, meanDiff: round(md), sdDiff: round(sdd),
    diffCI: ciAround(md, se, alpha, df),
    ciLevel: Math.round((1 - alpha) * 100),
    t: round(t, 4), df, p: roundP(tTwoSidedP(t, df)),
    effect: { name: "Cohen's d（配对）", value: round(md / sdd, 4) },
    direction: md > 0 ? '第一列更大' : md < 0 ? '第二列更大' : '无差异',
  }
}

/** Mann-Whitney U（秩和检验），正态近似 + 结校正 + 连续性校正 */
export function mannWhitney(a, b) {
  const n1 = a.length
  const n2 = b.length
  if (n1 < 2 || n2 < 2) throw new Error('每组至少需要 2 个有效观测（当前 ' + n1 + ' / ' + n2 + '）')
  const all = [...a, ...b]
  const ranks = rank(all)
  const r1 = ranks.slice(0, n1).reduce((x, y) => x + y, 0)
  const u1 = r1 - (n1 * (n1 + 1)) / 2
  const u2 = n1 * n2 - u1
  const u = Math.min(u1, u2)
  const mu = (n1 * n2) / 2
  const tie = tieCorrection(all)
  const n = n1 + n2
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tie / (n * (n - 1))))
  const z = sigma > 0 ? (u - mu + 0.5) / sigma : 0
  return {
    method: 'Mann-Whitney U 检验',
    n1, n2,
    median1: round(median(a)), median2: round(median(b)),
    U: round(u, 2), U1: round(u1, 2), U2: round(u2, 2),
    z: round(z, 4),
    p: roundP(2 * (1 - normalCdf(Math.abs(z)))),
    effect: { name: '秩二列相关 r', value: round(2 * u1 / (n1 * n2) - 1, 4) },
    direction: median(a) > median(b) ? '第一组中位数更大' : median(a) < median(b) ? '第二组中位数更大' : '中位数相同',
  }
}

/** Wilcoxon 配对符号秩检验，正态近似 + 结校正 */
export function wilcoxon(a, b) {
  if (a.length !== b.length) throw new Error('配对检验要求两列长度一致')
  const diffs = a.map((v, i) => v - b[i]).filter(d => d !== 0)
  const n = diffs.length
  if (n < 6) throw new Error('非零差值不足 6 个（当前 ' + n + '），无法可靠近似')
  const ranks = rank(diffs.map(Math.abs))
  let wPlus = 0
  for (let i = 0; i < n; i += 1) if (diffs[i] > 0) wPlus += ranks[i]
  const mu = (n * (n + 1)) / 4
  const tie = tieCorrection(diffs.map(Math.abs))
  const sigma = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tie / 48)
  const z = sigma > 0 ? (wPlus - mu - 0.5) / sigma : 0
  return {
    method: 'Wilcoxon 配对符号秩检验',
    n,
    medianDiff: round(median(diffs)),
    W: round(wPlus, 2),
    z: round(z, 4),
    p: roundP(2 * (1 - normalCdf(Math.abs(z)))),
    effect: { name: '秩相关 r', value: round(z / Math.sqrt(n), 4) },
  }
}

/** 单因素方差分析 */
export function anova(groups, opts = {}) {
  const alpha = opts.alpha || 0.05
  const k = groups.length
  const all = groups.flatMap(g => g.values)
  const n = all.length
  if (k < 2) throw new Error('方差分析至少需要两组')
  if (n - k < 1) throw new Error('误差自由度为 0，样本不足')
  const grand = mean(all)
  let ssb = 0
  for (const g of groups) ssb += g.values.length * (mean(g.values) - grand) ** 2
  let ssw = 0
  for (const g of groups) {
    const m = mean(g.values)
    for (const v of g.values) ssw += (v - m) ** 2
  }
  const sst = ssb + ssw
  const df1 = k - 1
  const df2 = n - k
  if (!(ssw > 0)) throw new Error('组内方差为 0，无法计算 F 统计量')
  const F = (ssb / df1) / (ssw / df2)
  return {
    method: '单因素方差分析（One-way ANOVA）',
    k, n,
    ssb: round(ssb), ssw: round(ssw), sst: round(sst),
    df1, df2,
    F: round(F, 4),
    p: roundP(fUpperP(F, df1, df2)),
    effect: { name: 'η²', value: round(ssb / sst, 4), omega2: round(Math.max(0, (ssb - df1 * (ssw / df2)) / (sst + ssw / df2)), 4) },
    groups: groups.map(g => ({ name: g.name, ...describe(g.values) })),
    alpha,
  }
}

/** Kruskal-Wallis 秩和检验 */
export function kruskalWallis(groups) {
  const k = groups.length
  const all = groups.flatMap(g => g.values)
  const n = all.length
  if (k < 2) throw new Error('检验至少需要两组')
  const ranks = rank(all)
  let offset = 0
  let sumTerm = 0
  const groupRanks = []
  for (const g of groups) {
    const rs = ranks.slice(offset, offset + g.values.length)
    offset += g.values.length
    const meanRank = rs.reduce((x, y) => x + y, 0) / rs.length
    groupRanks.push({ name: g.name, n: g.values.length, meanRank: round(meanRank, 3), median: round(median(g.values)) })
    sumTerm += g.values.length * meanRank ** 2
  }
  const tie = tieCorrection(all)
  const H = (12 / (n * (n + 1))) * sumTerm - 3 * (n + 1)
  const Hc = tie ? H / (1 - tie / (n ** 3 - n)) : H
  const df = k - 1
  return {
    method: 'Kruskal-Wallis 秩和检验',
    k, n, df,
    H: round(Hc, 4),
    p: roundP(chi2UpperP(Hc, df)),
    effect: { name: 'ε²', value: round(Math.max(0, (Hc - k + 1) / (n - k)), 4) },
    groups: groupRanks,
  }
}

/** 卡方独立性检验 */
export function chiSquare(table, rowLabels, colLabels) {
  const rows = table.length
  const cols = table[0] ? table[0].length : 0
  if (rows < 2 || cols < 2) throw new Error('列联表至少需要 2×2')
  const rowSums = table.map(r => r.reduce((a, b) => a + b, 0))
  const colSums = []
  for (let c = 0; c < cols; c += 1) colSums.push(table.reduce((a, r) => a + (r[c] || 0), 0))
  const n = rowSums.reduce((a, b) => a + b, 0)
  if (!n) throw new Error('列联表为空')
  let chi2 = 0
  let minExpected = Infinity
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const expected = (rowSums[r] * colSums[c]) / n
      if (expected > 0) minExpected = Math.min(minExpected, expected)
      if (expected > 0) chi2 += ((table[r][c] || 0) - expected) ** 2 / expected
    }
  }
  const df = (rows - 1) * (cols - 1)
  const notes = []
  if (minExpected < 5) notes.push('有单元格期望频数 < 5（最小 ' + round(minExpected, 2) + '），卡方近似可能不可靠')
  return {
    method: '卡方独立性检验',
    rows, cols, n, df,
    chi2: round(chi2, 4),
    p: roundP(chi2UpperP(chi2, df)),
    effect: { name: "Cramér's V", value: round(Math.sqrt(chi2 / (n * Math.min(rows - 1, cols - 1))), 4) },
    minExpected: round(minExpected, 2),
    rowLabels, colLabels,
    notes,
  }
}

/** D'Agostino-Pearson 正态性检验（基于偏度与峰度，n ≥ 8） */
export function normality(values) {
  const n = values.length
  if (n < 8) throw new Error('正态性检验至少需要 8 个观测（当前 ' + n + '）')
  const m = mean(values)
  let m2 = 0, m3 = 0, m4 = 0
  for (const v of values) {
    const d = v - m
    m2 += d * d
    m3 += d ** 3
    m4 += d ** 4
  }
  m2 /= n; m3 /= n; m4 /= n
  if (!(m2 > 0)) throw new Error('方差为 0，无法检验正态性')
  const skew = m3 / m2 ** 1.5
  const kurt = m4 / (m2 * m2) - 3

  // 偏度的 Z
  const y = skew * Math.sqrt(((n + 1) * (n + 3)) / (6 * (n - 2)))
  const beta2 = (3 * (n * n + 27 * n - 70) * (n + 1) * (n + 3)) / ((n - 2) * (n + 5) * (n + 7) * (n + 9))
  const w2 = -1 + Math.sqrt(2 * (beta2 - 1))
  const delta = 1 / Math.sqrt(0.5 * Math.log(w2))
  const alphaS = Math.sqrt(2 / (w2 - 1))
  const zSkew = delta * Math.asinh(y / alphaS)

  // 峰度的 Z
  const e = 3 * (n - 1) / (n + 1)
  const varK = (24 * n * (n - 2) * (n - 3)) / ((n + 1) ** 2 * (n + 3) * (n + 5))
  const x = (kurt + 3 - e) / Math.sqrt(varK)
  const sqrtBeta1 = (6 * (n * n - 5 * n + 2) / ((n + 7) * (n + 9))) * Math.sqrt((6 * (n + 3) * (n + 5)) / (n * (n - 2) * (n - 3)))
  const a = 6 + (8 / sqrtBeta1) * (2 / sqrtBeta1 + Math.sqrt(1 + 4 / (sqrtBeta1 * sqrtBeta1)))
  const term1 = 1 - 2 / (9 * a)
  const denom = 1 + x * Math.sqrt(2 / (a - 4))
  const zKurt = (term1 - Math.cbrt(denom)) / Math.sqrt(2 / (9 * a))

  const K2 = zSkew ** 2 + zKurt ** 2
  const p = chi2UpperP(K2, 2)
  return {
    method: "D'Agostino-Pearson 正态性检验",
    n,
    skewness: round(skew, 4),
    kurtosis: round(kurt, 4),
    K2: round(K2, 4),
    p: roundP(p),
    normal: p !== null && p >= 0.05,
    note: p === null ? null : (p >= 0.05 ? '未拒绝正态假设（p ≥ 0.05）' : '拒绝正态假设（p < 0.05），建议用非参数方法'),
  }
}

/** Levene 方差齐性检验（Brown-Forsythe 变体：以中位数为中心） */
export function levene(groups) {
  const k = groups.length
  if (k < 2) throw new Error('方差齐性检验至少需要两组')
  const z = groups.map(g => {
    const md = median(g.values)
    return g.values.map(v => Math.abs(v - md))
  })
  const all = z.flat()
  const n = all.length
  if (n - k < 1) throw new Error('样本不足，无法检验方差齐性')
  const grand = mean(all)
  let ssb = 0
  for (const zs of z) ssb += zs.length * (mean(zs) - grand) ** 2
  let ssw = 0
  for (const zs of z) {
    const m = mean(zs)
    for (const v of zs) ssw += (v - m) ** 2
  }
  const df1 = k - 1
  const df2 = n - k
  if (!(ssw > 0)) {
    // 各组离差完全一致时方差显然齐；组内为 0 但组间不同则说明方差不齐
    if (!(ssb > 0)) {
      return { method: 'Levene 方差齐性检验（Brown-Forsythe）', k, n, df1, df2, F: 0, p: 1, equalVariance: true, note: '各组离差完全一致，视为方差齐' }
    }
    return { method: 'Levene 方差齐性检验（Brown-Forsythe）', k, n, df1, df2, F: null, p: 0, equalVariance: false, note: '组内离差为 0 但组间不同，方差不齐' }
  }
  const F = (ssb / df1) / (ssw / df2)
  const p = fUpperP(F, df1, df2)
  return {
    method: 'Levene 方差齐性检验（Brown-Forsythe）',
    k, n, df1, df2,
    F: round(F, 4),
    p: roundP(p),
    equalVariance: p !== null && p >= 0.05,
    note: p !== null && p >= 0.05 ? '未拒绝方差齐性（p ≥ 0.05）' : '方差不齐（p < 0.05），建议用 Welch 或非参数方法',
  }
}

export const TEST_KINDS = [
  't_test', 'mann_whitney', 'wilcoxon', 'anova', 'kruskal_wallis', 'chi_square', 'normality', 'levene',
]

// ---------- 学生化极差分布（Tukey HSD 用） ----------

// 节点只在启动时算一次；64 点对 [0,8]×φ 的积分足够（与 scipy 对照误差 < 1e-7）。
const GL_NODES = (() => {
  const n = 64
  const x = new Array(n)
  const w = new Array(n)
  for (let i = 0; i < n; i += 1) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5))
    let z1
    let pp = 1
    do {
      let p1 = 1
      let p2 = 0
      for (let j = 0; j < n; j += 1) {
        const p3 = p2
        p2 = p1
        p1 = ((2 * j + 1) * z * p2 - j * p3) / (j + 1)
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1)
      z1 = z
      z = z1 - p1 / pp
    } while (Math.abs(z - z1) > 1e-15)
    x[i] = z
    w[i] = 2 / ((1 - z * z) * pp * pp)
  }
  return { x, w }
})()

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI)
const phi = (x) => INV_SQRT_2PI * Math.exp((-x * x) / 2)

/** k 个独立标准正态的极差 ≤ r 的概率：P(R ≤ r) = k∫φ(x)[Φ(x)−Φ(x−r)]^(k−1)dx */
function rangeCdf(r, k) {
  if (!(r > 0)) return 0
  const half = 8
  let sum = 0
  for (let i = 0; i < GL_NODES.x.length; i += 1) {
    const x = GL_NODES.x[i] * half
    const inner = normalCdf(x) - normalCdf(x - r)
    if (inner <= 0) continue
    sum += GL_NODES.w[i] * phi(x) * inner ** (k - 1)
  }
  return Math.min(1, Math.max(0, k * sum * half))
}

/** s = sqrt(χ²_df/df) 的密度 */
function sDensity(s, df) {
  if (!(s > 0)) return 0
  const logf = (df / 2) * Math.log(df) - (df / 2 - 1) * Math.LN2 - logGamma(df / 2)
    + (df - 1) * Math.log(s) - (df * s * s) / 2
  return Math.exp(logf)
}

/**
 * P(Q ≤ q)：对 s 做自适应 Simpson（Q 的形状是「极差 / 样本标准差」）。
 * 有限自由度必须积这一层，否则 df 小时 p 值会偏；df 很大时退化成无限自由度公式。
 */
function studentizedRangeCdf(q, k, df) {
  if (!(q > 0)) return 0
  if (!Number.isFinite(df) || df > 1e5) return rangeCdf(q, k)
  const sMax = 1 + 15 / Math.sqrt(df)
  const f = (s) => sDensity(s, df) * rangeCdf(q * s, k)
  const simpson = (a, b, fa, fm, fb) => ((b - a) / 6) * (fa + 4 * fm + fb)
  const recur = (a, b, fa, fm, fb, whole, depth) => {
    const m = (a + b) / 2
    const lm = (a + m) / 2
    const rm = (m + b) / 2
    const flm = f(lm)
    const frm = f(rm)
    const left = simpson(a, m, fa, flm, fm)
    const right = simpson(m, b, fm, frm, fb)
    const delta = left + right - whole
    if (depth <= 0 || Math.abs(delta) <= 1e-10) return left + right + delta / 15
    return recur(a, m, fa, flm, fm, left, depth - 1) + recur(m, b, fm, frm, fb, right, depth - 1)
  }
  const a = 1e-6
  const m = (a + sMax) / 2
  const fa = f(a)
  const fm = f(m)
  const fb = f(sMax)
  const whole = simpson(a, sMax, fa, fm, fb)
  return Math.min(1, Math.max(0, recur(a, sMax, fa, fm, fb, whole, 18)))
}

/** 学生化极差上尾概率 P(Q ≥ q) */
export function studentizedRangeP(q, k, df) {
  if (!(q > 0) || !(k >= 2)) return 1
  return Math.min(1, Math.max(0, 1 - studentizedRangeCdf(q, k, df)))
}

const SR_CRIT_CACHE = new Map()

/** 学生化极差临界值 q_{1−α}(k, df)，二分求解 */
export function studentizedRangeCritical(alpha, k, df) {
  const a = alpha || 0.05
  const key = a + '|' + k + '|' + df
  if (SR_CRIT_CACHE.has(key)) return SR_CRIT_CACHE.get(key)
  let lo = 0.01
  let hi = 60
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2
    if (studentizedRangeCdf(mid, k, df) < 1 - a) lo = mid
    else hi = mid
    if (hi - lo < 1e-9) break
  }
  const value = (lo + hi) / 2
  SR_CRIT_CACHE.set(key, value)
  return value
}

// ---------- 事后多重比较 ----------

/** 单因素组内均方（MSE）与自由度，Tukey / Bonferroni 共用 */
function pooledWithin(groups) {
  const k = groups.length
  const n = groups.reduce((s, g) => s + g.values.length, 0)
  const df = n - k
  if (k < 2) throw new Error('事后比较至少需要两组')
  if (df < 1) throw new Error('误差自由度为 0（每组观测太少）')
  let ssw = 0
  for (const g of groups) {
    const m = mean(g.values)
    for (const v of g.values) ssw += (v - m) ** 2
  }
  return { k, n, df, mse: ssw / df, ssw }
}

/** Tukey HSD（Tukey-Kramer 不等样本量版） */
export function tukeyHSD(groups, opts = {}) {
  const alpha = opts.alpha || 0.05
  const { k, n, df, mse } = pooledWithin(groups)
  if (!(mse > 0)) throw new Error('组内方差为 0，无法做 Tukey HSD')
  const qCrit = studentizedRangeCritical(alpha, k, df)
  const pairs = []
  for (let i = 0; i < groups.length; i += 1) {
    for (let j = i + 1; j < groups.length; j += 1) {
      const a = groups[i]
      const b = groups[j]
      const diff = mean(a.values) - mean(b.values)
      const se = Math.sqrt((mse / 2) * (1 / a.values.length + 1 / b.values.length))
      if (!(se > 0)) continue
      const q = Math.abs(diff) / se
      const p = studentizedRangeP(q, k, df)
      pairs.push({
        a: a.name, b: b.name,
        diff: round(diff, 4),
        se: round(se, 4),
        q: round(q, 4),
        p: roundP(p),
        ci: { low: round(diff - qCrit * se), high: round(diff + qCrit * se) },
        significant: p < alpha,
      })
    }
  }
  return {
    method: 'Tukey HSD（Tukey-Kramer，不等样本量）',
    k, n, df, mse: round(mse, 6), qCritical: round(qCrit, 4),
    familySize: pairs.length, alpha, ciLevel: Math.round((1 - alpha) * 100),
    pairs,
  }
}

/** 成对 t 检验 + Bonferroni（或不做校正）校正 */
export function pairwiseT(groups, opts = {}) {
  const alpha = opts.alpha || 0.05
  const adjust = opts.adjust === 'none' ? 'none' : 'bonferroni'
  const { k, n, df, mse } = pooledWithin(groups)
  if (!(mse > 0)) throw new Error('组内方差为 0，无法做成对 t 检验')
  const m = (k * (k - 1)) / 2
  const pairAlpha = adjust === 'bonferroni' ? alpha / m : alpha
  const crit = tCritical(pairAlpha, df)
  const pooledSd = Math.sqrt(mse)
  const pairs = []
  for (let i = 0; i < groups.length; i += 1) {
    for (let j = i + 1; j < groups.length; j += 1) {
      const a = groups[i]
      const b = groups[j]
      const diff = mean(a.values) - mean(b.values)
      const se = Math.sqrt(mse * (1 / a.values.length + 1 / b.values.length))
      if (!(se > 0)) continue
      const t = diff / se
      const pRaw = tTwoSidedP(t, df)
      const pAdj = adjust === 'bonferroni' ? Math.min(1, pRaw * m) : pRaw
      pairs.push({
        a: a.name, b: b.name,
        diff: round(diff, 4),
        se: round(se, 4),
        t: round(t, 4),
        pRaw: roundP(pRaw),
        p: roundP(pAdj),
        ci: { low: round(diff - crit * se), high: round(diff + crit * se) },
        d: round(diff / pooledSd, 4),
        significant: pAdj < alpha,
      })
    }
  }
  return {
    method: adjust === 'bonferroni' ? '成对 t 检验 + Bonferroni 校正' : '成对 t 检验（多重比较未校正）',
    k, n, df, mse: round(mse, 6), familySize: m, adjust, alpha,
    ciLevel: Math.round((1 - pairAlpha) * 100),
    pairs,
  }
}

/** Dunn 秩和成对比较（Kruskal-Wallis 之后用） */
export function dunn(groups, opts = {}) {
  const alpha = opts.alpha || 0.05
  const adjust = ['bonferroni', 'bh'].includes(opts.adjust) ? opts.adjust : 'bonferroni'
  const k = groups.length
  if (k < 2) throw new Error('事后比较至少需要两组')
  const all = groups.flatMap(g => g.values)
  const n = all.length
  const ranks = rank(all)
  const tie = tieCorrection(all)
  // 秩的方差（带结校正）：N(N+1)/12 − Σ(t³−t)/(12(N−1))
  const variance = (n * (n + 1)) / 12 - (n > 1 ? tie / (12 * (n - 1)) : 0)
  const offsets = []
  let cursor = 0
  for (const g of groups) {
    offsets.push({ name: g.name, n: g.values.length, meanRank: mean(ranks.slice(cursor, cursor + g.values.length)) })
    cursor += g.values.length
  }
  const m = (k * (k - 1)) / 2
  const pairs = []
  for (let i = 0; i < offsets.length; i += 1) {
    for (let j = i + 1; j < offsets.length; j += 1) {
      const a = offsets[i]
      const b = offsets[j]
      const se = Math.sqrt(variance * (1 / a.n + 1 / b.n))
      if (!(se > 0)) continue
      const z = (a.meanRank - b.meanRank) / se
      const pRaw = Math.min(1, 2 * (1 - normalCdf(Math.abs(z))))
      pairs.push({
        a: a.name, b: b.name,
        meanRankDiff: round(a.meanRank - b.meanRank, 3),
        z: round(z, 4),
        pRaw: roundP(pRaw),
        significantRaw: pRaw < alpha,
      })
    }
  }
  // 校正
  const sorted = [...pairs].map((p, i) => ({ ...p, i })).sort((x, y) => x.pRaw - y.pRaw)
  let running = 0
  sorted.forEach((item, rankIndex) => {
    let adj
    if (adjust === 'bonferroni') adj = Math.min(1, item.pRaw * m)
    else {
      adj = Math.min(1, item.pRaw * m / (rankIndex + 1))
      running = Math.max(running, adj)
      adj = running
    }
    pairs[item.i].p = roundP(adj)
    pairs[item.i].significant = adj < alpha
  })
  return {
    method: 'Dunn 秩和成对比较（' + (adjust === 'bh' ? 'Benjamini-Hochberg' : 'Bonferroni') + ' 校正）',
    k, n, familySize: m, adjust, alpha,
    rankVariance: round(variance, 4),
    groups: offsets.map(o => ({ name: o.name, n: o.n, meanRank: round(o.meanRank, 3) })),
    pairs,
  }
}

// ---------- 多元线性回归（OLS） ----------

/** 高斯-约当求逆（部分主元），奇异时抛错 */
function invertMatrix(matrix) {
  const n = matrix.length
  const a = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))])
  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let r = col + 1; r < n; r += 1) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r
    if (Math.abs(a[pivot][col]) < 1e-12) throw new Error('设计矩阵奇异：预测变量之间完全共线，请去掉重复或线性相关的列')
    if (pivot !== col) { const tmp = a[pivot]; a[pivot] = a[col]; a[col] = tmp }
    const pv = a[col][col]
    for (let c = 0; c < 2 * n; c += 1) a[col][c] /= pv
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = a[r][col]
      if (!factor) continue
      for (let c = 0; c < 2 * n; c += 1) a[r][c] -= factor * a[col][c]
    }
  }
  return a.map(row => row.slice(n))
}

/**
 * 多元 OLS。y 是因变量数组，predictors 形如 [{name, values}]，行已对齐且无缺失。
 * 只支持数值自变量：分类自变量请先用 where 拆子集，或 derive 成 0/1 哑变量。
 */
export function ols(y, predictors, opts = {}) {
  const alpha = opts.alpha || 0.05
  const intercept = opts.intercept !== false
  const n = y.length
  const p = predictors.length
  if (!p) throw new Error('回归至少需要一个自变量')
  if (n < p + (intercept ? 2 : 1)) throw new Error('样本量不足（n=' + n + '，变量 ' + p + ' 个）')
  const cols = predictors.map(pr => pr.values)
  const design = []
  for (let i = 0; i < n; i += 1) {
    const row = intercept ? [1] : []
    for (const col of cols) row.push(col[i])
    design.push(row)
  }
  const k = intercept ? p + 1 : p
  // X'X 与 X'y
  const xtx = Array.from({ length: k }, () => new Array(k).fill(0))
  const xty = new Array(k).fill(0)
  for (let i = 0; i < n; i += 1) {
    for (let a = 0; a < k; a += 1) {
      xty[a] += design[i][a] * y[i]
      for (let b = 0; b < k; b += 1) xtx[a][b] += design[i][a] * design[i][b]
    }
  }
  const inv = invertMatrix(xtx)
  const beta = new Array(k).fill(0)
  for (let a = 0; a < k; a += 1) {
    let s = 0
    for (let b = 0; b < k; b += 1) s += inv[a][b] * xty[b]
    beta[a] = s
  }
  let sse = 0
  const fitted = []
  for (let i = 0; i < n; i += 1) {
    let pred = 0
    for (let a = 0; a < k; a += 1) pred += design[i][a] * beta[a]
    fitted.push(pred)
    sse += (y[i] - pred) ** 2
  }
  const dfResid = n - k
  if (dfResid < 1) throw new Error('残差自由度为 0（n=' + n + '，参数 ' + k + ' 个）')
  const mse = sse / dfResid
  const meanY = mean(y)
  let sst = 0
  for (const v of y) sst += (v - meanY) ** 2
  const r2 = sst > 0 ? 1 - sse / sst : null
  const dfModel = intercept ? k - 1 : k
  const ssr = sst - sse
  const F = dfModel > 0 && mse > 0 ? (ssr / dfModel) / mse : null
  const crit = tCritical(alpha, dfResid)
  const sdY = sd(y)
  const notes = []
  const residuals = y.map((v, i) => v - fitted[i])
  // 稳健标准误（ sandwich ）：HC1 用 n/(n−k) 缩放，HC3 用 e²/(1−h)² 加权，
  // 后者对杠杆点更保守。异方差或残差明显不齐时，经典 SE 会低估不确定性。
  const robustType = opts.robust === 'hc1' ? 'HC1' : opts.robust === 'hc3' ? 'HC3' : null
  let robustCov = null
  if (robustType) {
    const meat = Array.from({ length: k }, () => new Array(k).fill(0))
    const scale = robustType === 'HC1' ? n / dfResid : 1
    for (let i = 0; i < n; i += 1) {
      let h = 0
      for (let a = 0; a < k; a += 1) {
        for (let b = 0; b < k; b += 1) h += design[i][a] * inv[a][b] * design[i][b]
      }
      let w = residuals[i] ** 2 * scale
      if (robustType === 'HC3') {
        const denom = Math.max(1e-8, 1 - h)
        w = (residuals[i] / denom) ** 2
      }
      for (let a = 0; a < k; a += 1) {
        for (let b = 0; b < k; b += 1) meat[a][b] += w * design[i][a] * design[i][b]
      }
    }
    robustCov = Array.from({ length: k }, () => new Array(k).fill(0))
    for (let a = 0; a < k; a += 1) {
      for (let b = 0; b < k; b += 1) {
        let s = 0
        for (let c = 0; c < k; c += 1) {
          for (let d = 0; d < k; d += 1) s += inv[a][c] * meat[c][d] * inv[d][b]
        }
        robustCov[a][b] = s
      }
    }
    notes.push(robustType + ' 稳健标准误：F 统计量与 R² 仍是经典口径，检验时以稳健 t/p 为准')
  }
  const terms = []
  for (let a = 0; a < k; a += 1) {
    const isIntercept = intercept && a === 0
    const name = isIntercept ? '（截距）' : predictors[intercept ? a - 1 : a].name
    const seClassic = Math.sqrt(Math.max(0, inv[a][a] * mse))
    const se = robustCov ? Math.sqrt(Math.max(0, robustCov[a][a])) : seClassic
    const t = se > 0 ? beta[a] / se : null
    const term = {
      name,
      coef: round(beta[a], 6),
      se: round(se, 6),
      seClassic: round(seClassic, 6),
      t: t === null ? null : round(t, 4),
      p: t === null ? null : roundP(tTwoSidedP(t, dfResid)),
      ci: { low: round(beta[a] - crit * se), high: round(beta[a] + crit * se) },
    }
    if (!isIntercept) {
      const sx = sd(predictors[intercept ? a - 1 : a].values)
      term.stdCoef = sdY > 0 ? round((beta[a] * sx) / sdY, 4) : null
    }
    terms.push(term)
  }
  // VIF：相关矩阵求逆后对角即 VIF（含截距的模型下等价于 1/(1−R²_j)）。>10 提示共线。
  let vifs = null
  if (p >= 2) {
    vifs = []
    const corr = []
    for (let a = 0; a < p; a += 1) {
      corr.push([])
      for (let b = 0; b < p; b += 1) {
        if (a === b) { corr[a].push(1); continue }
        const va = predictors[a].values
        const vb = predictors[b].values
        const ma = mean(va)
        const mb = mean(vb)
        let num = 0
        let da = 0
        let db = 0
        for (let i = 0; i < va.length; i += 1) {
          num += (va[i] - ma) * (vb[i] - mb)
          da += (va[i] - ma) ** 2
          db += (vb[i] - mb) ** 2
        }
        corr[a].push(da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0)
      }
    }
    let invCorr = null
    try { invCorr = invertMatrix(corr) } catch { invCorr = null }
    for (let a = 0; a < p; a += 1) {
      const diag = invCorr ? invCorr[a][a] : null
      vifs.push({ name: predictors[a].name, vif: diag === null || !Number.isFinite(diag) ? null : round(diag, 3) })
    }
    const high = vifs.filter(v => v.vif !== null && v.vif > 10)
    if (high.length) notes.push('VIF > 10：' + high.map(v => v.name + '（' + v.vif + '）').join('、') + '，系数可能不稳定')
    if (vifs.some(v => v.vif === null)) notes.push('相关矩阵奇异：有自变量能被其余变量完全线性表出')
  }
  return {
    method: '普通最小二乘回归（OLS，' + (intercept ? '含截距' : '无截距') + '）',
    n, k: p, dfModel, dfResid,
    intercept: Boolean(intercept),
    seType: robustType || 'classic',
    terms,
    vif: vifs,
    r2: r2 === null ? null : round(r2, 4),
    adjR2: r2 === null ? null : round(1 - ((1 - r2) * (n - 1)) / dfResid, 4),
    F: F === null ? null : round(F, 4),
    fP: F === null ? null : roundP(fUpperP(F, dfModel, dfResid)),
    sse: round(sse, 4), sst: round(sst, 4), mse: round(mse, 6),
    rmse: round(Math.sqrt(mse), 4),
    residual: {
      mean: round(mean(residuals), 6),
      sd: round(sd(residuals), 4),
      min: round(Math.min(...residuals), 4),
      max: round(Math.max(...residuals), 4),
    },
    alpha, ciLevel: Math.round((1 - alpha) * 100),
    notes,
  }
}

/**
 * 二分类 Logistic 回归（IRLS / Newton-Raphson）。
 * y 只接受 0/1 或布尔值；分类自变量需在调用方先做哑变量。
 * 分离（separation）时系数会飙到很大，这时给 notes 提示而不是假装结果可靠。
 */
export function logistic(y, predictors, opts = {}) {
  const alpha = opts.alpha || 0.05
  const intercept = opts.intercept !== false
  const n = y.length
  const p = predictors.length
  if (!p) throw new Error('回归至少需要一个自变量')
  if (n < p + (intercept ? 2 : 1)) throw new Error('样本量不足（n=' + n + '，变量 ' + p + ' 个）')
  const ones = y.filter(v => v === 1).length
  if (!ones || ones === n) throw new Error('因变量只有一个取值（' + ones + '/' + n + '），无法拟合 Logistic 回归')
  const k = intercept ? p + 1 : p
  const design = []
  for (let i = 0; i < n; i += 1) {
    const row = intercept ? [1] : []
    for (const pr of predictors) row.push(pr.values[i])
    design.push(row)
  }
  const notes = []
  const sigmoid = (z) => 1 / (1 + Math.exp(-z))
  let beta = new Array(k).fill(0)
  // 起点用 0 即可；IRLS 对这类问题收敛稳定，50 次足够。
  let converged = false
  let iterations = 0
  let lastWx = null
  for (let iter = 0; iter < 50; iter += 1) {
    const probs = design.map(row => {
      let z = 0
      for (let a = 0; a < k; a += 1) z += row[a] * beta[a]
      return sigmoid(z)
    })
    const wx = Array.from({ length: k }, () => new Array(k).fill(0))
    const grad = new Array(k).fill(0)
    for (let i = 0; i < n; i += 1) {
      const pr = Math.min(1 - 1e-10, Math.max(1e-10, probs[i]))
      const w = pr * (1 - pr)
      for (let a = 0; a < k; a += 1) {
        grad[a] += design[i][a] * (y[i] - probs[i])
        for (let b = 0; b < k; b += 1) wx[a][b] += w * design[i][a] * design[i][b]
      }
    }
    let invWx
    try { invWx = invertMatrix(wx) } catch { throw new Error('信息矩阵奇异：自变量之间共线，或某个自变量把样本完全分开') }
    lastWx = invWx
    const step = new Array(k).fill(0)
    for (let a = 0; a < k; a += 1) {
      let s = 0
      for (let b = 0; b < k; b += 1) s += invWx[a][b] * grad[b]
      step[a] = s
    }
    beta = beta.map((v, a) => v + step[a])
    iterations = iter + 1
    if (Math.max(...step.map(Math.abs)) < 1e-8) { converged = true; break }
  }
  if (!lastWx) throw new Error('Logistic 回归未能初始化')
  const probs = design.map(row => {
    let z = 0
    for (let a = 0; a < k; a += 1) z += row[a] * beta[a]
    return sigmoid(z)
  })
  let ll = 0
  for (let i = 0; i < n; i += 1) {
    const pr = Math.min(1 - 1e-12, Math.max(1e-12, probs[i]))
    ll += y[i] === 1 ? Math.log(pr) : Math.log(1 - pr)
  }
  const baseRate = ones / n
  const llNull = ones * Math.log(baseRate) + (n - ones) * Math.log(1 - baseRate)
  const lr = 2 * (ll - llNull)
  const dfModel = k - (intercept ? 1 : 0)
  const zc = 1.959963984540054
  const terms = []
  for (let a = 0; a < k; a += 1) {
    const isIntercept = intercept && a === 0
    const name = isIntercept ? '（截距）' : predictors[intercept ? a - 1 : a].name
    const se = Math.sqrt(Math.max(0, lastWx[a][a]))
    const z = se > 0 ? beta[a] / se : null
    const term = {
      name,
      coef: round(beta[a], 6),
      se: round(se, 6),
      z: z === null ? null : round(z, 4),
      p: z === null ? null : roundP(2 * (1 - normalCdf(Math.abs(z)))),
      ci: { low: round(beta[a] - zc * se), high: round(beta[a] + zc * se) },
      oddsRatio: round(Math.exp(beta[a]), 4),
      orCi: { low: round(Math.exp(beta[a] - zc * se), 4), high: round(Math.exp(beta[a] + zc * se), 4) },
    }
    if (!isIntercept && typeof predictors[intercept ? a - 1 : a].unit === 'string') term.unit = predictors[intercept ? a - 1 : a].unit
    terms.push(term)
  }
  // 判别力：0.5 阈值准确率 + 基于秩的 AUC（等价于 Mann-Whitney U）
  let correct = 0
  for (let i = 0; i < n; i += 1) if ((probs[i] >= 0.5 ? 1 : 0) === y[i]) correct += 1
  const ranks = rank(probs)
  let rankSumPos = 0
  for (let i = 0; i < n; i += 1) if (y[i] === 1) rankSumPos += ranks[i]
  const auc = ones && ones < n ? (rankSumPos - (ones * (ones + 1)) / 2) / (ones * (n - ones)) : null
  if (!converged) notes.push('IRLS 未在 50 次内收敛（' + iterations + ' 次），系数可能不可靠；留意是否分离或共线')
  const maxAbs = Math.max(...beta.map(Math.abs))
  if (converged && maxAbs > 8) notes.push('有系数绝对值 > 8，可能存在完全分离（某个自变量把两类样本分开了），p 值与 OR 会被放大')
  return {
    method: '二分类 Logistic 回归（IRLS / 最大似然）',
    n, k: p, dfModel, intercept: Boolean(intercept),
    converged, iterations,
    terms,
    logLik: round(ll, 4),
    logLikNull: round(llNull, 4),
    lrChi2: round(lr, 4),
    lrP: roundP(chi2UpperP(lr, dfModel || 1)),
    mcfaddenR2: round(1 - ll / llNull, 4),
    aic: round(-2 * ll + 2 * k, 3),
    bic: round(-2 * ll + k * Math.log(n), 3),
    baseRate: round(baseRate, 4),
    accuracy: round(correct / n, 4),
    auc: auc === null ? null : round(auc, 4),
    alpha, ciLevel: Math.round((1 - alpha) * 100),
    notes,
  }
}

/** 偏相关：先把 x、y 各自对其余变量做 OLS，再对残差求相关 */
export function partialCorrelation(x, y, controls) {
  const n = x.length
  const cs = controls || []
  if (n < cs.length + 3) throw new Error('配对样本不足（n=' + n + '），无法控制 ' + cs.length + ' 个变量后求偏相关')
  const residualOf = (target) => {
    if (!cs.length) return target.slice()
    const fit = ols(target, cs, { intercept: true })
    const res = target.slice()
    // 用系数重算拟合值，避免依赖 ols 内部细节
    for (let i = 0; i < n; i += 1) {
      let pred = fit.terms[0].coef
      for (let c = 0; c < cs.length; c += 1) pred += fit.terms[c + 1].coef * cs[c].values[i]
      res[i] = target[i] - pred
    }
    return res
  }
  const rx = residualOf(x)
  const ry = residualOf(y)
  const mx = mean(rx)
  const my = mean(ry)
  let num = 0
  let dx = 0
  let dy = 0
  for (let i = 0; i < n; i += 1) {
    num += (rx[i] - mx) * (ry[i] - my)
    dx += (rx[i] - mx) ** 2
    dy += (ry[i] - my) ** 2
  }
  if (!(dx > 0 && dy > 0)) throw new Error('控制这些变量后残差方差为 0，偏相关无法定义')
  const r = num / Math.sqrt(dx * dy)
  const df = n - cs.length - 2
  const t = Math.abs(r) < 1 ? r * Math.sqrt(df / (1 - r * r)) : null
  return {
    r: round(r, 6),
    t: t === null ? null : round(t, 4),
    df,
    n,
    p: t === null ? 0 : roundP(tTwoSidedP(t, df)),
    controls: cs.map(c => c.name),
  }
}
