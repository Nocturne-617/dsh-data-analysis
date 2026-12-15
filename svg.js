/**
 * 静态 SVG 出图。
 *
 * 设计取向跟 matplotlib 一致：一次性把坐标轴、刻度、网格、图例画死在图里，出图之后
 * 不响应任何操作（没有 hover、拖拽、缩放、图例点击）。前端把这段字符串原样插进 DOM，
 * 交互能力由「临时对话」补——用户想知道某个点的数值，直接问模型，比悬停更省事。
 *
 * 三条实现约定：
 * 1. **不丢数据**：调用方给多少点就画多少点，这里没有任何抽样/截断。点数多到几万时
 *    靠 path 合并（一个元素承载全部线段/柱子）来保证体积与渲染速度，而不是靠少画。
 * 2. **颜色走 CSS 变量**：文字、网格、坐标轴都取 dsh 主题变量，深浅色切换时不用重绘；
 *    导出 PNG 时前端再把变量替换成具体颜色（canvas 里的 SVG 拿不到页面变量）。
 * 3. **纯字符串**：不依赖 DOM、不依赖任何绘图库，宿主（Node）与测试脚本都能直接调用。
 */

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", system-ui, sans-serif'

// 类目/系列多到十几种时循环取色；顺序照顾色盲友好与深浅底的可读性
const PALETTE = ['#1F6B5C', '#2F80A8', '#C47A2C', '#8B4D9A', '#B94A48', '#4A7C59', '#7A6A55', '#3F6C8F', '#6C8EBF', '#A0522D']

const COLOR = {
  text: 'var(--dsw-alias-label-primary,#1c1c1e)',
  muted: 'var(--dsw-alias-label-secondary,#6b6b70)',
  grid: 'var(--dsw-alias-border-l3,#d5d5d9)',
  axis: 'var(--dsw-alias-label-secondary,#6b6b70)',
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 坐标数字：压到 1 位小数，几万个点时字符串体积差一倍 */
function xy(value, digits = 1) {
  if (!Number.isFinite(value)) return '0'
  const rounded = Number(value.toFixed(digits))
  return String(rounded)
}

/** 刻度/标签文本：整数不带小数点，大数走科学计数，小数最多 3 位 */
function fmtValue(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs !== 0 && (abs >= 1e6 || abs < 1e-3)) {
    return Number(value.toExponential(1)).toExponential(1).replace('e+', 'e')
  }
  if (Number.isInteger(value)) return String(value)
  return String(Number(value.toFixed(abs >= 100 ? 0 : abs >= 10 ? 1 : 3)))
}

/**
 * 轴范围与刻度，照 matplotlib 的 MaxNLocator 简化版：步长只取 1/2/2.5/5×10^k，
 * 这样刻度总是「整齐的数字」，不会出现 0.3333 这种读数。
 * baseline=true 用于柱状/直方/误差棒：基线钉在 0，不为了留白把轴拉到负数区。
 */
function niceScale(values, { target = 5, baseline = false } = {}) {
  const finite = values.filter(v => typeof v === 'number' && Number.isFinite(v))
  if (!finite.length) return { min: 0, max: 1, ticks: [0, 1] }
  let dataMin = Math.min(...finite)
  let dataMax = Math.max(...finite)
  if (dataMin === dataMax) {
    const pad = Math.abs(dataMin) > 0 ? Math.abs(dataMin) * 0.1 : 1
    dataMin -= pad
    dataMax += pad
  }
  let min
  let max
  if (baseline) {
    // 柱子从 0 长出来：轴的下界就是 0（数据为负时才往下延伸）
    min = Math.min(0, dataMin)
    max = Math.max(0, dataMax)
  } else {
    const pad = (dataMax - dataMin) * 0.06
    min = dataMin - pad
    max = dataMax + pad
  }
  const span = max - min || 1
  const raw = span / Math.max(1, target)
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag
  const lo = baseline ? min : Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks = []
  for (let v = lo, guard = 0; v <= hi + step / 2 && guard < 400; v += step, guard += 1) {
    ticks.push(Number(v.toPrecision(12)))
  }
  return { min: lo, max: hi, ticks }
}

/** 对数轴的刻度：整十次幂，跨度过大时每 2/5 个数量级取一次 */
function logScale(values) {
  const positive = values.filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
  if (!positive.length) return { min: 1, max: 10, ticks: [1, 10], log: true }
  let min = Math.min(...positive)
  let max = Math.max(...positive)
  if (min === max) { min /= 10; max *= 10 }
  const lo = Math.floor(Math.log10(min))
  const hi = Math.ceil(Math.log10(max))
  const decades = Math.max(1, hi - lo)
  const stride = decades > 12 ? 5 : decades > 6 ? 2 : 1
  const ticks = []
  for (let e = lo; e <= hi; e += stride) ticks.push(Number(Math.pow(10, e).toPrecision(6)))
  if (ticks[ticks.length - 1] !== Number(Math.pow(10, hi).toPrecision(6))) ticks.push(Number(Math.pow(10, hi).toPrecision(6)))
  return { min: Math.pow(10, lo), max: Math.pow(10, hi), ticks, log: true }
}

function makeScale(scale, pxMin, pxMax, isLog) {
  if (isLog) {
    const l0 = Math.log10(scale.min)
    const l1 = Math.log10(scale.max)
    return (v) => {
      if (!(v > 0)) return pxMin
      const t = (Math.log10(v) - l0) / (l1 - l0 || 1)
      return pxMin + t * (pxMax - pxMin)
    }
  }
  return (v) => pxMin + ((v - scale.min) / (scale.max - scale.min || 1)) * (pxMax - pxMin)
}

function text(x, y, value, { size = 11, fill = COLOR.muted, anchor = 'middle', weight = null, rotate = null } = {}) {
  const transform = rotate === null ? '' : ' transform="rotate(' + rotate + ' ' + xy(x) + ' ' + xy(y) + ')"'
  return '<text x="' + xy(x) + '" y="' + xy(y) + '" font-size="' + size + '" fill="' + fill + '" text-anchor="' + anchor + '"'
    + (weight ? ' font-weight="' + weight + '"' : '') + transform + '>' + esc(value) + '</text>'
}

function line(x1, y1, x2, y2, { stroke = COLOR.grid, width = 1, dash = null, opacity = 1 } = {}) {
  return '<line x1="' + xy(x1) + '" y1="' + xy(y1) + '" x2="' + xy(x2) + '" y2="' + xy(y2)
    + '" stroke="' + stroke + '" stroke-width="' + width + '"'
    + (dash ? ' stroke-dasharray="' + dash + '"' : '') + (opacity === 1 ? '' : ' stroke-opacity="' + opacity + '"') + '/>'
}

/** 类目轴标签太密时就隔几个显示一个，但柱子/点在数据上一个不少 */
function labelStride(count, width, rotate = false) {
  if (count <= 0) return 1
  // 斜排标签每个要占更多横向空间，按 60px 估
  const room = Math.max(1, Math.floor(width / (rotate ? 62 : 46)))
  return Math.max(1, Math.ceil(count / room))
}

function rotateLabels(labels) {
  if (labels.length > 8) return true
  const longest = labels.reduce((n, s) => Math.max(n, String(s == null ? '' : s).length), 0)
  return longest > 6
}

function legend(items, { x, y, width }) {
  // 图例靠右上，超过一列就往下排；宽度按最长名字估算，避免压到绘图区
  const perCol = Math.min(items.length, 6)
  const colWidth = Math.min(width * 0.36, 190)
  const cols = Math.max(1, Math.ceil(items.length / perCol))
  const parts = []
  items.forEach((item, i) => {
    const col = Math.floor(i / perCol)
    const row = i % perCol
    const cx = x - (cols - col - 1) * colWidth - 8
    const cy = y + row * 16
    parts.push('<rect x="' + xy(cx - 10) + '" y="' + xy(cy - 6) + '" width="9" height="9" rx="2" fill="' + item.color + '"/>')
    parts.push(text(cx - 14, cy + 2, clampLabel(item.label, 18), { size: 11, fill: COLOR.text, anchor: 'end' }))
  })
  return parts.join('')
}

function clampLabel(value, max) {
  const s = String(value == null ? '' : value)
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function frame(parts, { W, H, title }) {
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H
    + '" role="img" aria-label="' + esc(title) + '" font-family=\'' + FONT + '\' class="da-svg">'
    + '<title>' + esc(title) + '</title>'
    + '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="var(--dsw-alias-bg-base,#ffffff)"/>'
    + parts.join('')
    + '</svg>'
}

/** 绘图区：左留刻度、下留类目名（可能斜排）、上留图例 */
function box(W, H, { rotate = false, legendCount = 0, rightPad = 24 } = {}) {
  const left = 66
  const right = W - Math.max(rightPad, 24)
  const top = legendCount ? 26 + Math.ceil(Math.min(legendCount, 12) / 3) * 16 : 24
  const bottom = H - (rotate ? 78 : 48)
  return { left, right, top, bottom, plotW: right - left, plotH: bottom - top }
}

function valueAxis(scale, mapY, boxWidth, left, isLog) {
  const parts = []
  for (const tick of scale.ticks) {
    const y = mapY(tick)
    parts.push(line(left, y, left + boxWidth, y, { stroke: COLOR.grid, dash: tick === 0 ? null : '3 3', opacity: 0.9 }))
    parts.push(text(left - 8, y + 4, fmtValue(tick), { anchor: 'end', fill: COLOR.muted }))
  }
  parts.push(line(left, mapY(scale.min), left, mapY(scale.max), { stroke: COLOR.axis }))
  return parts.join('')
}

function categoryAxis(labels, { left, top, bottom, plotW, rotate }) {
  const band = plotW / Math.max(1, labels.length)
  const stride = labelStride(labels.length, plotW, rotate)
  const parts = []
  parts.push(line(left, bottom, left + plotW, bottom, { stroke: COLOR.axis }))
  labels.forEach((label, i) => {
    if (i % stride !== 0) return
    const cx = left + band * (i + 0.5)
    if (rotate) {
      parts.push(text(cx, bottom + 14, clampLabel(label, 24), { size: 10, rotate: -35, anchor: 'end' }))
    } else {
      parts.push(text(cx, bottom + 16, clampLabel(label, 16), { size: 10 }))
    }
  })
  return { parts: parts.join(''), band }
}

function axisNames(xLabel, yLabel, { left, top, bottom, right }, rotate) {
  const parts = []
  if (yLabel) {
    const cy = (top + bottom) / 2
    parts.push('<text x="' + xy(16) + '" y="' + xy(cy) + '" font-size="11" fill="' + COLOR.muted + '" text-anchor="middle" transform="rotate(-90 16 ' + xy(cy) + ')">' + esc(clampLabel(yLabel, 28)) + '</text>')
  }
  if (xLabel) parts.push(text((left + right) / 2, bottom + (rotate ? 62 : 36), clampLabel(xLabel, 30), { size: 11, fill: COLOR.muted }))
  return parts.join('')
}

function seriesColor(index) {
  return PALETTE[index % PALETTE.length]
}

/** 柱状/折线的公共取值：类目、各系列的点、是否多系列 */
function categoryModel(chart) {
  const isMulti = Array.isArray(chart.multi) && chart.multi.length > 0
  if (isMulti) {
    const labels = (chart.multi[0].data || []).map(p => p.x)
    return { labels, series: chart.multi.map((s, i) => ({ name: s.name, points: s.data || [], color: seriesColor(i) })), isMulti }
  }
  const points = Array.isArray(chart.series) ? chart.series : []
  return { labels: points.map(p => p.x), series: [{ name: chart.yLabel || '', points, color: seriesColor(0) }], isMulti: false }
}

function drawBar(chart, W, H) {
  const { labels, series, isMulti } = categoryModel(chart)
  if (!labels.length) return emptySvg(W, H, chart.title)
  const values = series.flatMap(s => s.points.map(p => p.y))
  const scale = niceScale(values, { baseline: true })
  const rotate = rotateLabels(labels.map(String))
  const b = box(W, H, { rotate, legendCount: isMulti ? series.length : 0 })
  const mapY = makeScale(scale, b.bottom, b.top, false)
  const { parts: catParts, band } = categoryAxis(labels.map(String), { ...b, rotate })
  const parts = [valueAxis(scale, mapY, b.plotW, b.left, false), catParts, axisNames(chart.xLabel, chart.yLabel, b, rotate)]

  const groupCount = series.length
  const barBand = band * (groupCount > 1 ? 0.82 / groupCount : 0.7)
  const zero = mapY(scale.min <= 0 && scale.max >= 0 ? 0 : scale.min)

  if (labels.length > 1200) {
    // 类目非常多时，每个系列用一个 path 承载全部柱子：几万个点也不会产生几万个元素
    series.forEach((s, si) => {
      const d = []
      s.points.forEach((p, i) => {
        if (typeof p.y !== 'number' || !Number.isFinite(p.y)) return
        const x0 = b.left + band * i + band * (groupCount > 1 ? 0.09 + (0.82 / groupCount) * si : 0.15)
        const y = mapY(p.y)
        d.push('M' + xy(x0) + ' ' + xy(zero) + 'h' + xy(barBand) + 'V' + xy(y) + 'h' + xy(-barBand) + 'Z')
      })
      parts.push('<path d="' + d.join('') + '" fill="' + s.color + '" fill-opacity="0.9"/>')
    })
  } else {
    series.forEach((s, si) => {
      const cells = []
      s.points.forEach((p, i) => {
        if (typeof p.y !== 'number' || !Number.isFinite(p.y)) return
        const x = b.left + band * i + band * (groupCount > 1 ? 0.09 + (0.82 / groupCount) * si : 0.15)
        const y = mapY(p.y)
        const top = Math.min(y, zero)
        const height = Math.max(0.8, Math.abs(zero - y))
        cells.push('<rect x="' + xy(x) + '" y="' + xy(top) + '" width="' + xy(barBand) + '" height="' + xy(height) + '" rx="' + (band > 14 ? 2 : 0) + '" fill="' + s.color + '"/>')
      })
      parts.push(cells.join(''))
    })
  }
  if (isMulti) parts.push(legend(series.map(s => ({ label: s.name, color: s.color })), { x: b.right, y: b.top - 6, width: b.plotW }))
  return frame(parts, { W, H, title: chart.title })
}

function drawLine(chart, W, H) {
  const { labels, series, isMulti } = categoryModel(chart)
  if (!labels.length) return emptySvg(W, H, chart.title)
  // 数值型 X 按真实数值定位（matplotlib 的默认行为），类目型均分。
  // 否则温度从 175 到 187 这种连续序列会被画成等间距，趋势的陡缓就失真了。
  const numericX = labels.length > 1 && labels.every(v => v !== null && v !== '' && Number.isFinite(Number(v)))
  const values = series.flatMap(s => s.points.map(p => p.y))
  const scale = niceScale(values, { baseline: false })
  const rotate = numericX ? false : rotateLabels(labels.map(String))
  const b = box(W, H, { rotate, legendCount: isMulti ? series.length : 0 })
  const mapY = makeScale(scale, b.bottom, b.top, false)
  const parts = [valueAxis(scale, mapY, b.plotW, b.left, false)]
  let xOf
  if (numericX) {
    const sx = niceScale(labels.map(Number), { baseline: false })
    const mapX = makeScale(sx, b.left, b.right, false)
    xOf = (i) => mapX(Number(labels[i]))
    parts.push(line(b.left, b.bottom, b.right, b.bottom, { stroke: COLOR.axis }))
    sx.ticks.forEach(tick => {
      const x = mapX(tick)
      parts.push(line(x, b.bottom, x, b.top, { stroke: COLOR.grid, dash: '3 3', opacity: 0.7 }))
      parts.push(text(x, b.bottom + 16, fmtValue(tick), { size: 10 }))
    })
  } else {
    const cat = categoryAxis(labels.map(String), { ...b, rotate })
    xOf = (i) => b.left + cat.band * (i + 0.5)
    parts.push(cat.parts)
  }
  parts.push(axisNames(chart.xLabel, chart.yLabel, b, rotate))
  const showDots = labels.length <= 60

  series.forEach((s) => {
    // 缺值处断开，避免把两段不相连的数据连成一条假趋势
    const segs = []
    let current = []
    s.points.forEach((p, i) => {
      const ok = typeof p.y === 'number' && Number.isFinite(p.y)
      if (!ok) { if (current.length) { segs.push(current); current = [] } return }
      current.push('L' + xy(xOf(i)) + ' ' + xy(mapY(p.y)))
    })
    if (current.length) segs.push(current)
    const d = segs.map(seg => 'M' + seg[0].slice(1) + seg.join('')).join('')
    parts.push('<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/>')
    if (showDots) {
      const dots = s.points.map((p, i) => (typeof p.y === 'number' && Number.isFinite(p.y)
        ? '<circle cx="' + xy(xOf(i)) + '" cy="' + xy(mapY(p.y)) + '" r="2.4" fill="' + s.color + '"/>'
        : '')).join('')
      parts.push(dots)
    }
  })
  if (isMulti) parts.push(legend(series.map(s => ({ label: s.name, color: s.color })), { x: b.right, y: b.top - 6, width: b.plotW }))
  return frame(parts, { W, H, title: chart.title })
}

function drawHist(chart, W, H) {
  const bins = (Array.isArray(chart.series) ? chart.series : []).filter(b => typeof b.y === 'number')
  if (!bins.length) return emptySvg(W, H, chart.title)
  const labels = bins.map(b => fmtValue(b.x0) + '–' + fmtValue(b.x1))
  const scale = niceScale(bins.map(b => b.y), { baseline: true })
  const rotate = rotateLabels(labels)
  const b = box(W, H, { rotate })
  const mapY = makeScale(scale, b.bottom, b.top, false)
  const { parts: catParts, band } = categoryAxis(labels, { ...b, rotate })
  const parts = [valueAxis(scale, mapY, b.plotW, b.left, false), catParts, axisNames(chart.xLabel, '频数', b, rotate)]
  const zero = mapY(Math.max(0, scale.min))
  const cells = bins.map((bin, i) => {
    const x = b.left + band * i + band * 0.12
    const y = mapY(bin.y)
    return '<rect x="' + xy(x) + '" y="' + xy(Math.min(y, zero)) + '" width="' + xy(band * 0.76) + '" height="' + xy(Math.max(0.8, Math.abs(zero - y)))
      + '" fill="' + seriesColor(0) + '"/>'
  })
  parts.push(cells.join(''))
  return frame(parts, { W, H, title: chart.title })
}

function drawScatter(chart, W, H) {
  const groups = Array.isArray(chart.groups) && chart.groups.length
    ? chart.groups.map((g, i) => ({ name: g.name, points: g.points || [], color: seriesColor(i) }))
    : [{ name: chart.yLabel || '', points: Array.isArray(chart.series) ? chart.series : [], color: seriesColor(0) }]
  const all = groups.flatMap(g => g.points)
  if (!all.length) return emptySvg(W, H, chart.title)
  const xLog = Boolean(chart.log && chart.log.x)
  const yLog = Boolean(chart.log && chart.log.y)
  const xs = all.map(p => p.x)
  const ys = all.map(p => p.y)
  const sx = xLog ? logScale(xs) : niceScale(xs)
  const sy = yLog ? logScale(ys) : niceScale(ys)
  const b = box(W, H, { legendCount: groups.length > 1 ? groups.length : 0 })
  const mapX = makeScale(sx, b.left, b.right, xLog)
  const mapY = makeScale(sy, b.bottom, b.top, yLog)
  const parts = [valueAxis(sy, mapY, b.plotW, b.left, yLog), axisNames(chart.xLabel, chart.yLabel, b, false)]
  parts.push(line(b.left, b.bottom, b.right, b.bottom, { stroke: COLOR.axis }))
  sx.ticks.forEach(tick => {
    const x = mapX(tick)
    parts.push(line(x, b.bottom, x, b.top, { stroke: COLOR.grid, dash: '3 3', opacity: 0.8 }))
    parts.push(text(x, b.bottom + 16, fmtValue(tick), { size: 10 }))
  })

  const dense = all.length > 4000
  groups.forEach(g => {
    if (dense) {
      // 点太多时用 path 画方块：一个元素装几万个点，浏览器不会为每个点建节点
      const d = g.points.map(p => 'M' + xy(mapX(p.x) - 1) + ' ' + xy(mapY(p.y) - 1) + 'h2v2h-2z').join('')
      parts.push('<path d="' + d + '" fill="' + g.color + '" fill-opacity="0.62"/>')
    } else {
      const dots = g.points.map(p => '<circle cx="' + xy(mapX(p.x)) + '" cy="' + xy(mapY(p.y)) + '" r="2.8" fill="' + g.color + '" fill-opacity="0.72"/>').join('')
      parts.push(dots)
    }
  })
  if (groups.length > 1) parts.push(legend(groups.map(g => ({ label: g.name, color: g.color })), { x: b.right, y: b.top - 6, width: b.plotW }))
  return frame(parts, { W, H, title: chart.title })
}

function drawBox(chart, W, H) {
  const boxes = (Array.isArray(chart.series) ? chart.series : []).filter(b => b && typeof b.q1 === 'number')
  if (!boxes.length) return emptySvg(W, H, chart.title)
  const values = []
  boxes.forEach(b => { values.push(b.min, b.max) })
  const scale = niceScale(values)
  const labels = boxes.map(b => String(b.x))
  const rotate = rotateLabels(labels)
  const b = box(W, H, { rotate })
  const mapY = makeScale(scale, b.bottom, b.top, false)
  const { parts: catParts, band } = categoryAxis(labels, { ...b, rotate })
  const parts = [valueAxis(scale, mapY, b.plotW, b.left, false), catParts, axisNames(chart.xLabel, chart.yLabel, b, rotate)]
  const width = Math.min(band * 0.5, 46)
  boxes.forEach((bx, i) => {
    const cx = b.left + band * (i + 0.5)
    parts.push(line(cx, mapY(bx.min), cx, mapY(bx.max), { stroke: COLOR.axis, width: 1.2 }))
    parts.push(line(cx - width * 0.28, mapY(bx.min), cx + width * 0.28, mapY(bx.min), { stroke: COLOR.axis, width: 1.2 }))
    parts.push(line(cx - width * 0.28, mapY(bx.max), cx + width * 0.28, mapY(bx.max), { stroke: COLOR.axis, width: 1.2 }))
    parts.push('<rect x="' + xy(cx - width / 2) + '" y="' + xy(mapY(bx.q3)) + '" width="' + xy(width) + '" height="' + xy(Math.max(1, mapY(bx.q1) - mapY(bx.q3)))
      + '" fill="' + seriesColor(0) + '" fill-opacity="0.22" stroke="' + seriesColor(0) + '" stroke-width="1.2"/>')
    parts.push(line(cx - width / 2, mapY(bx.median), cx + width / 2, mapY(bx.median), { stroke: seriesColor(0), width: 2 }))
    const outliers = Array.isArray(bx.outliers) ? bx.outliers : []
    if (outliers.length) {
      parts.push(outliers.map(v => '<circle cx="' + xy(cx) + '" cy="' + xy(mapY(v)) + '" r="1.9" fill="' + COLOR.muted + '" fill-opacity="0.7"/>').join(''))
    }
  })
  return frame(parts, { W, H, title: chart.title })
}

function drawErrorBar(chart, W, H) {
  const bars = (Array.isArray(chart.series) ? chart.series : []).filter(b => b && typeof b.y === 'number')
  if (!bars.length) return emptySvg(W, H, chart.title)
  const lows = bars.map(b => b.y - (b.err || 0))
  const highs = bars.map(b => b.y + (b.err || 0))
  const scale = niceScale([...lows, ...highs], { baseline: true })
  const labels = bars.map(b => String(b.x))
  const rotate = rotateLabels(labels)
  const b = box(W, H, { rotate })
  const mapY = makeScale(scale, b.bottom, b.top, false)
  const { parts: catParts, band } = categoryAxis(labels, { ...b, rotate })
  const parts = [valueAxis(scale, mapY, b.plotW, b.left, false), catParts, axisNames(chart.xLabel, chart.yLabel, b, rotate)]
  const zero = mapY(Math.max(0, scale.min))
  const width = Math.min(band * 0.5, 52)
  bars.forEach((bar, i) => {
    const cx = b.left + band * (i + 0.5)
    const y = mapY(bar.y)
    parts.push('<rect x="' + xy(cx - width / 2) + '" y="' + xy(Math.min(y, zero)) + '" width="' + xy(width) + '" height="' + xy(Math.max(0.8, Math.abs(zero - y)))
      + '" fill="' + seriesColor(0) + '" fill-opacity="0.9"/>')
    if (bar.err) {
      const hi = mapY(bar.y + bar.err)
      const lo = mapY(bar.y - bar.err)
      parts.push(line(cx, hi, cx, lo, { stroke: COLOR.text, width: 1.3 }))
      parts.push(line(cx - width * 0.3, hi, cx + width * 0.3, hi, { stroke: COLOR.text, width: 1.3 }))
      parts.push(line(cx - width * 0.3, lo, cx + width * 0.3, lo, { stroke: COLOR.text, width: 1.3 }))
    }
  })
  return frame(parts, { W, H, title: chart.title })
}

function drawHeatmap(chart, W, H) {
  const cells = (Array.isArray(chart.series) ? chart.series : []).filter(c => c && c.x && c.y)
  const cols = Array.isArray(chart.computed && chart.computed.cols) && chart.computed.cols.length
    ? chart.computed.cols
    : [...new Set(cells.map(c => c.x))]
  if (!cols.length) return emptySvg(W, H, chart.title)
  const left = 96
  const top = 24
  const size = Math.max(10, Math.min((W - left - 96) / cols.length, (H - top - 62) / cols.length, 46))
  const gridW = size * cols.length
  const rotate = rotateLabels(cols)
  const parts = []
  const valueAt = (x, y) => {
    const hit = cells.find(c => c.x === x && c.y === y)
    return hit ? hit.v : null
  }
  const showText = size >= 26
  cols.forEach((rowName, ri) => {
    cols.forEach((colName, ci) => {
      const v = valueAt(colName, rowName)
      const x = left + ci * size
      const y = top + ri * size
      if (v === null || v === undefined) {
        parts.push('<rect x="' + xy(x) + '" y="' + xy(y) + '" width="' + xy(size) + '" height="' + xy(size) + '" fill="none" stroke="' + COLOR.grid + '"/>')
        parts.push(text(x + size / 2, y + size / 2 + 4, '—', { size: 10 }))
        return
      }
      const color = v >= 0 ? '#1F6B5C' : '#B94A48'
      const opacity = Math.min(1, Math.abs(v)) * 0.9 + 0.06
      parts.push('<rect x="' + xy(x) + '" y="' + xy(y) + '" width="' + xy(size) + '" height="' + xy(size) + '" fill="' + color + '" fill-opacity="' + xy(opacity, 3) + '" stroke="var(--dsw-alias-bg-base,#fff)" stroke-width="0.5"/>')
      if (showText) parts.push(text(x + size / 2, y + size / 2 + 4, v.toFixed(2), { size: Math.min(11, size / 3), fill: COLOR.text }))
    })
    parts.push(text(left - 8, top + ri * size + size / 2 + 4, clampLabel(rowName, 14), { anchor: 'end', size: 10, fill: COLOR.muted }))
  })
  cols.forEach((name, ci) => {
    if (ci % labelStride(cols.length, gridW) !== 0) return
    const cx = left + ci * size + size / 2
    if (rotate) parts.push(text(cx, top + gridW + 14, clampLabel(name, 18), { size: 10, rotate: -35, anchor: 'end' }))
    else parts.push(text(cx, top + gridW + 16, clampLabel(name, 14), { size: 10 }))
  })
  // 右侧色标：负红正绿，刻度 -1 / 0 / 1
  const barX = left + gridW + 26
  const barH = Math.min(gridW, 160)
  parts.push('<defs><linearGradient id="da-heat" x1="0" y1="1" x2="0" y2="0">'
    + '<stop offset="0%" stop-color="#B94A48"/><stop offset="50%" stop-color="#f2f2f4"/><stop offset="100%" stop-color="#1F6B5C"/>'
    + '</linearGradient></defs>')
  parts.push('<rect x="' + xy(barX) + '" y="' + xy(top) + '" width="12" height="' + xy(barH) + '" fill="url(#da-heat)" stroke="' + COLOR.grid + '"/>')
  ;[-1, 0, 1].forEach(v => {
    const y = top + barH * (1 - (v + 1) / 2)
    parts.push(text(barX + 18, y + 4, v === 1 ? '+1' : String(v), { size: 10, anchor: 'start' }))
  })
  return frame(parts, { W, H, title: chart.title })
}

function emptySvg(W, H, title) {
  return frame([text(W / 2, H / 2, '这张图没有可绘制的数据', { size: 12, fill: COLOR.muted })], { W, H, title: title || '图表' })
}

/**
 * 出图入口：给一个 chart（compute.js 的 buildChart 结果），返回完整 SVG 字符串。
 * 画布尺寸按图型选默认值；传 width/height 可以覆盖（导出高分辨率时用）。
 */
export function renderChartSvg(chart, { width, height } = {}) {
  if (!chart || typeof chart !== 'object') return emptySvg(720, 320, '图表')
  const type = chart.type
  const W = Math.round(width || 880)
  const H = Math.round(height || (type === 'heatmap' ? 460 : 380))
  switch (type) {
    case 'line': return drawLine(chart, W, H)
    case 'bar': return drawBar(chart, W, H)
    case 'hist': return drawHist(chart, W, H)
    case 'scatter': return drawScatter(chart, W, H)
    case 'boxplot': return drawBox(chart, W, H)
    case 'errorbar': return drawErrorBar(chart, W, H)
    case 'heatmap': return drawHeatmap(chart, W, H)
    default: return emptySvg(W, H, chart.title)
  }
}

/** 导出 PNG 前把 CSS 变量换成实际颜色：canvas 里的 SVG 读不到页面变量 */
export function resolveSvgColors(svg, theme) {
  const map = {
    '--dsw-alias-label-primary': (theme && theme.text) || '#1c1c1e',
    '--dsw-alias-label-secondary': (theme && theme.muted) || '#6b6b70',
    '--dsw-alias-border-l3': (theme && theme.grid) || '#d5d5d9',
    '--dsw-alias-border-l2': (theme && theme.axis) || '#9a9aa0',
    '--dsw-alias-bg-base': (theme && theme.bg) || '#ffffff',
  }
  return String(svg || '').replace(/var\((--[a-z0-9-]+)\s*,\s*([^)]+)\)/gi, (whole, name, fallback) => {
    return map[name] !== undefined ? map[name] : fallback.trim()
  })
}