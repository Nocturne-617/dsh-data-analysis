/**
 * Host-side data parsing, profiling, aggregation and SVG chart rendering.
 * All numeric results shown to the user come from these functions, not from the LLM.
 */

import { createHash } from 'node:crypto'
import chardet from 'chardet'
import iconv from 'iconv-lite'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'

const TEXT_ENCODINGS = ['UTF-8', 'GB18030', 'GBK', 'GB2312', 'Big5', 'UTF-16LE', 'UTF-16BE', 'ISO-8859-1', 'windows-1252']

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function detectFileKind(fileName = '') {
  const lower = String(fileName).toLowerCase()
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.xlsm')) return 'excel'
  if (lower.endsWith('.tsv') || lower.endsWith('.tab')) return 'tsv'
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) return 'csv'
  return 'unknown'
}

function normalizeEncodingName(name) {
  if (!name) return 'UTF-8'
  const n = String(name).trim()
  const map = {
    utf8: 'UTF-8', 'utf-8': 'UTF-8', gbk: 'GBK', gb2312: 'GB2312', gb18030: 'GB18030',
    big5: 'Big5', ascii: 'UTF-8', 'windows-1252': 'windows-1252', 'iso-8859-1': 'ISO-8859-1',
  }
  const key = n.toLowerCase()
  if (map[key]) return map[key]
  if (iconv.encodingExists(n)) return n
  return 'UTF-8'
}

export function detectEncoding(bytes) {
  try {
    const detected = chardet.detect(bytes)
    if (!detected) return { encoding: 'UTF-8', confidence: 0, raw: null }
    if (typeof detected === 'string') {
      return { encoding: normalizeEncodingName(detected), confidence: 0.5, raw: detected }
    }
    return {
      encoding: normalizeEncodingName(detected.name || detected.encoding || 'UTF-8'),
      confidence: typeof detected.confidence === 'number' ? detected.confidence : 0.5,
      raw: detected.name || detected.encoding || null,
    }
  } catch {
    return { encoding: 'UTF-8', confidence: 0, raw: null }
  }
}

function decodeText(bytes, encoding) {
  const enc = normalizeEncodingName(encoding)
  if (!iconv.encodingExists(enc)) throw new Error('不支持的编码：' + encoding)
  let text = iconv.decode(Buffer.from(bytes), enc)
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text
}

function guessDelimiter(sample) {
  const lines = sample.split(/\r?\n/).slice(0, 8).filter(Boolean)
  if (!lines.length) return ','
  const candidates = [',', '\t', ';', '|']
  let best = ',', bestScore = -1
  for (const d of candidates) {
    const counts = lines.map(l => (l.match(new RegExp(d === '|' ? '\\|' : d, 'g')) || []).length)
    const nonzero = counts.filter(c => c > 0)
    if (!nonzero.length) continue
    const first = nonzero[0]
    const consistent = nonzero.every(c => c === first)
    const score = (consistent ? 100 : 0) + first * 10 + nonzero.length
    if (score > bestScore) { bestScore = score; best = d }
  }
  return best
}

function parseCsvText(text, delimiter) {
  const result = Papa.parse(text, {
    delimiter: delimiter || undefined,
    header: true,
    skipEmptyLines: 'greedy',
    dynamicTyping: false,
    transformHeader: (h) => String(h ?? '').trim(),
  })
  const fields = (result.meta.fields || []).filter(Boolean)
  const rows = (result.data || []).filter(row => row && typeof row === 'object')
  return {
    columns: fields.length ? fields : inferColumns(rows),
    rows,
    delimiter: result.meta.delimiter || delimiter || ',',
    errors: (result.errors || []).slice(0, 5).map(e => e.message || String(e)),
  }
}

function inferColumns(rows) {
  const set = new Set()
  for (const row of rows.slice(0, 50)) Object.keys(row || {}).forEach(k => set.add(k))
  return [...set]
}

function sheetToRows(sheet) {
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false })
  let columns = rows.length ? Object.keys(rows[0]) : []
  if (!columns.length) {
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
    if (aoa.length) {
      const header = (aoa[0] || []).map((c, i) => String(c || ('列' + (i + 1))))
      const body = aoa.slice(1).map(r => {
        const obj = {}
        header.forEach((h, i) => { obj[h] = r[i] ?? '' })
        return obj
      })
      return { columns: header, rows: body }
    }
  }
  return { columns, rows }
}

export function parseDataFile({ bytes, fileName, encoding, sheetName, delimiter, maxRows }) {
  const kind = detectFileKind(fileName)
  const buf = Buffer.from(bytes)
  const warnings = []
  if (kind === 'excel') {
    const wb = XLSX.read(buf, { type: 'buffer', cellDates: true })
    const sheets = wb.SheetNames || []
    if (!sheets.length) throw new Error('Excel 文件中没有工作表')
    const active = sheetName && sheets.includes(sheetName) ? sheetName : sheets[0]
    const parsedSheet = sheetToRows(wb.Sheets[active])
    const allRows = parsedSheet.rows
    const columns = parsedSheet.columns
    const limit = typeof maxRows === 'number' && maxRows > 0 ? maxRows : allRows.length
    const rows = allRows.slice(0, limit)
    return {
      kind: 'excel', encoding: null, encodingConfidence: null, delimiter: null,
      sheetNames: sheets, activeSheet: active, columns,
      rowCount: allRows.length, colCount: columns.length, rows,
      previewRows: rows.slice(0, 10), warnings, hash: sha256Hex(buf),
    }
  }
  if (kind === 'unknown') warnings.push('未能从扩展名识别格式，已按文本分隔表尝试解析')
  const detected = detectEncoding(buf)
  const enc = encoding ? normalizeEncodingName(encoding) : detected.encoding
  const text = decodeText(buf, enc)
  const forcedDelimiter = delimiter || (kind === 'tsv' ? '\t' : null) || guessDelimiter(text.slice(0, 4000))
  const parsed = parseCsvText(text, forcedDelimiter)
  if (parsed.errors.length) warnings.push(...parsed.errors)
  const allRows = parsed.rows
  const limit = typeof maxRows === 'number' && maxRows > 0 ? maxRows : allRows.length
  const rows = allRows.slice(0, limit)
  return {
    kind: kind === 'tsv' ? 'tsv' : 'csv',
    encoding: enc,
    encodingConfidence: encoding ? 1 : detected.confidence,
    detectedEncoding: detected.encoding,
    delimiter: parsed.delimiter === '\t' ? '\\t' : parsed.delimiter,
    delimiterRaw: parsed.delimiter,
    sheetNames: null, activeSheet: null,
    columns: parsed.columns, rowCount: allRows.length, colCount: parsed.columns.length,
    rows, previewRows: rows.slice(0, 10), warnings, hash: sha256Hex(buf),
    supportedEncodings: TEXT_ENCODINGS,
  }
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const s = String(value).trim().replace(/,/g, '')
  if (!s || s === 'NA' || s === 'NaN' || s === 'null' || s === 'None') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function inferColumnType(values) {
  let num = 0, nonEmpty = 0
  for (const v of values.slice(0, 200)) {
    if (v === null || v === undefined || String(v).trim() === '') continue
    nonEmpty += 1
    if (toNumber(v) !== null) num += 1
  }
  if (nonEmpty === 0) return 'empty'
  if (num / nonEmpty >= 0.85) return 'numeric'
  return 'categorical'
}

function quantile(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  const a = sorted[base]
  const b = sorted[Math.min(base + 1, sorted.length - 1)]
  return a + (b - a) * rest
}

function round(n, digits = 6) {
  if (n === null || n === undefined || Number.isNaN(n)) return null
  const p = 10 ** digits
  return Math.round(n * p) / p
}

function numericStats(nums) {
  if (!nums.length) return { count: 0, mean: null, std: null, min: null, q1: null, median: null, q3: null, max: null }
  const sorted = [...nums].sort((a, b) => a - b)
  const n = sorted.length
  const mean = sorted.reduce((a, b) => a + b, 0) / n
  const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / (n > 1 ? n - 1 : 1)
  return {
    count: n, mean: round(mean), std: round(Math.sqrt(variance)),
    min: round(sorted[0]), q1: round(quantile(sorted, 0.25)), median: round(quantile(sorted, 0.5)),
    q3: round(quantile(sorted, 0.75)), max: round(sorted[n - 1]),
  }
}

function valueCounts(values, topN = 10) {
  const map = new Map()
  let missing = 0
  for (const v of values) {
    if (v === null || v === undefined || String(v).trim() === '') { missing += 1; continue }
    const key = String(v)
    map.set(key, (map.get(key) || 0) + 1)
  }
  const items = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).map(([value, count]) => ({ value, count }))
  return { missing, unique: map.size, top: items }
}

function pearson(xs, ys) {
  const n = xs.length
  if (n < 3) return null
  const mx = xs.reduce((a, b) => a + b, 0) / n
  const my = ys.reduce((a, b) => a + b, 0) / n
  let num = 0, dx = 0, dy = 0
  for (let i = 0; i < n; i += 1) {
    const a = xs[i] - mx, b = ys[i] - my
    num += a * b; dx += a * a; dy += b * b
  }
  if (dx === 0 || dy === 0) return null
  return round(num / Math.sqrt(dx * dy), 4)
}

export function profileDataset(columns, rows) {
  const colProfiles = []
  const numericCols = []
  for (const col of columns) {
    const values = rows.map(r => r?.[col])
    const type = inferColumnType(values)
    const missing = values.filter(v => v === null || v === undefined || String(v).trim() === '').length
    const entry = { name: col, type, missing, missingRate: rows.length ? round(missing / rows.length, 4) : 0 }
    if (type === 'numeric') {
      const nums = values.map(toNumber).filter(v => v !== null)
      entry.stats = numericStats(nums)
      numericCols.push(col)
    } else {
      entry.counts = valueCounts(values, 8)
    }
    colProfiles.push(entry)
  }
  const correlations = []
  for (let i = 0; i < numericCols.length; i += 1) {
    for (let j = i + 1; j < numericCols.length; j += 1) {
      const a = numericCols[i], b = numericCols[j]
      const pairs = []
      for (let r = 0; r < rows.length; r += 1) {
        const x = toNumber(rows[r]?.[a]), y = toNumber(rows[r]?.[b])
        if (x !== null && y !== null) pairs.push([x, y])
      }
      const coeff = pearson(pairs.map(p => p[0]), pairs.map(p => p[1]))
      if (coeff !== null) correlations.push({ a, b, r: coeff, n: pairs.length })
    }
  }
  correlations.sort((x, y) => Math.abs(y.r) - Math.abs(x.r))
  return {
    rowCount: rows.length, colCount: columns.length, columns: colProfiles,
    correlations: correlations.slice(0, 20), numericColumns: numericCols,
    categoricalColumns: colProfiles.filter(c => c.type === 'categorical').map(c => c.name),
  }
}

function niceStep(raw, integer) {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1
  const exp = Math.floor(Math.log10(raw))
  const frac = raw / (10 ** exp)
  let nf
  if (frac <= 1 + 1e-9) nf = 1
  else if (frac <= 2 + 1e-9) nf = 2
  else if (frac <= 5 + 1e-9) nf = 5
  else nf = 10
  let step = nf * (10 ** exp)
  if (integer && step < 1) step = 1
  return step
}

// Choose round axis limits and tick step covering [lo, hi].
function niceAxis(lo, hi, opts = {}) {
  const integer = Boolean(opts.integer)
  let a = Math.min(lo, hi), b = Math.max(lo, hi)
  if (!Number.isFinite(a) || !Number.isFinite(b)) { a = 0; b = 1 }
  if (a === b) {
    const pad = integer ? 1 : (Math.abs(a) * 0.1 || 1)
    a -= pad; b += pad
  }
  const target = opts.targetTicks || 6
  let step = niceStep((b - a) / (target - 1), integer)
  for (let guard = 0; guard < 20; guard += 1) {
    let min = opts.minZero ? 0 : Math.floor(a / step + 1e-9) * step
    let max = opts.maxZero ? 0 : Math.ceil(b / step - 1e-9) * step
    // add breathing room when data sits exactly on the axis edge
    if (!opts.minZero && Math.abs(min - a) < step * 1e-6) min -= step
    if (!opts.maxZero && Math.abs(max - b) < step * 1e-6) max += step
    if (opts.minZero && a < 0) min = Math.floor(a / step + 1e-9) * step
    if (opts.maxZero && b > 0) max = Math.ceil(b / step - 1e-9) * step
    const n = Math.round((max - min) / step)
    if (n <= (opts.maxTicks || 10)) {
      const ticks = []
      for (let i = 0; i <= n; i += 1) ticks.push(round(min + i * step, 10))
      return { min: round(min, 10), max: round(max, 10), step: round(step, 10), ticks }
    }
    step = niceStep(step * 1.5, integer)
    if (integer && step < 2) step = 2
  }
  return { min: a, max: b, step: (b - a) / 5, ticks: [a, b] }
}

function decimalsForStep(step) {
  if (!(step > 0)) return 0
  let d = 0
  while (d < 8 && Math.abs(step * (10 ** d) - Math.round(step * (10 ** d))) > 1e-7) d += 1
  return d
}

function formatTick(v, step) {
  if (!Number.isFinite(v)) return ''
  const abs = Math.abs(v)
  if (abs >= 1e6 || (abs > 0 && abs < 1e-4)) return v.toExponential(1).replace('e+', 'e')
  const d = decimalsForStep(step)
  const s = v.toFixed(d)
  return s === '-' + (0).toFixed(d) ? (0).toFixed(d) : s
}

const UNIT_TOKENS = {
  c: '°C', '°c': '°C', degc: '°C', f: '°F', k: 'K',
  g: 'g', kg: 'kg', mg: 'mg', ug: 'μg', μg: 'μg',
  mm: 'mm', cm: 'cm', m: 'm', km: 'km', um: 'μm', nm: 'nm',
  s: 's', ms: 'ms', min: 'min', h: 'h', d: 'd',
  l: 'L', ml: 'mL', pct: '%', percent: '%',
}

// Make column names readable: underscores -> spaces, trailing unit token -> (unit).
export function prettyLabel(name) {
  const s = String(name ?? '').trim()
  if (!s) return ''
  const m = s.match(/^(.+?)[_\s]*[（(]([^()（）]+)[)）]$/)
  if (m) return m[1].replace(/_/g, ' ').trim() + ' (' + m[2].trim() + ')'
  const parts = s.split('_').filter(Boolean)
  if (parts.length >= 2) {
    const last = parts[parts.length - 1]
    const unit = UNIT_TOKENS[last.toLowerCase()]
    if (unit) return parts.slice(0, -1).join(' ') + ' (' + unit + ')'
  }
  return parts.length ? parts.join(' ') : s
}

const AGG_ZH = { count: '计数', mean: '均值', sum: '合计', median: '中位数', min: '最小值', max: '最大值' }

function histogram(nums, bins = 8) {
  if (!nums.length) return { counts: [], edges: [] }
  const min = Math.min(...nums), max = Math.max(...nums)
  const target = Math.min(12, Math.max(4, bins || 8))
  if (min === max) {
    const axis = niceAxis(min - 1, max + 1, { targetTicks: 5 })
    return { counts: [nums.length], edges: [axis.min, axis.max], axis }
  }
  let width = niceStep((max - min) / target, false)
  for (let guard = 0; guard < 10; guard += 1) {
    const start = Math.floor(min / width + 1e-9) * width
    const end = Math.ceil(max / width - 1e-9) * width
    let n = Math.round((end - start) / width)
    if (n < 1) n = 1
    if (n <= target + 3) {
      const edges = Array.from({ length: n + 1 }, (_, i) => round(start + i * width, 10))
      const counts = Array(n).fill(0)
      for (const v of nums) {
        let idx = Math.floor((v - start) / width + 1e-9)
        if (idx >= n) idx = n - 1
        if (idx < 0) idx = 0
        counts[idx] += 1
      }
      return { counts, edges, width }
    }
    width = niceStep(width * 1.5, false)
  }
  return { counts: [nums.length], edges: [min, max] }
}

function aggregate(rows, { groupBy, value, agg }) {
  const groups = new Map()
  for (const row of rows) {
    const key = groupBy ? String(row?.[groupBy] ?? '') : '_all'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const items = []
  for (const [key, list] of groups.entries()) {
    let y = null
    if (agg === 'count' || !value) y = list.length
    else {
      const nums = list.map(r => toNumber(r?.[value])).filter(v => v !== null)
      if (!nums.length) y = null
      else if (agg === 'sum') y = nums.reduce((a, b) => a + b, 0)
      else if (agg === 'median') { const s = [...nums].sort((a, b) => a - b); y = quantile(s, 0.5) }
      else if (agg === 'min') y = Math.min(...nums)
      else if (agg === 'max') y = Math.max(...nums)
      else y = nums.reduce((a, b) => a + b, 0) / nums.length
    }
    items.push({ x: key === '' ? '（缺失）' : key, y: y === null ? null : round(y, 6), n: list.length })
  }
  items.sort((a, b) => {
    if (typeof a.y === 'number' && typeof b.y === 'number') return b.y - a.y
    return String(a.x).localeCompare(String(b.x), 'zh')
  })
  return items
}

export function buildChart(spec, columns, rows) {
  const type = String(spec.type || 'bar').toLowerCase()
  const title = spec.title || '图表'
  const xCol = spec.x || spec.groupBy || columns[0]
  const yCol = spec.y || null
  const agg = spec.agg || (yCol ? 'mean' : 'count')
  const id = spec.id || ('chart-' + Date.now())
  let series = [], xLabel = xCol || '', yLabel = '', computed = {}
  let yInteger = false, xNumeric = false, edges = null
  const kind = type === 'histogram' ? 'hist' : type
  if (kind === 'hist') {
    const col = (spec.x && columns.includes(spec.x)) ? spec.x : (yCol || xCol)
    const nums = rows.map(r => toNumber(r?.[col])).filter(v => v !== null)
    const autoBins = Math.max(5, Math.min(12, Math.ceil(Math.sqrt(nums.length))))
    const hist = histogram(nums, spec.bins || autoBins)
    edges = hist.edges
    series = hist.counts.map((c, i) => ({ x0: edges[i], x1: edges[i + 1], y: c }))
    xLabel = prettyLabel(col); yLabel = '频数'
    yInteger = true; xNumeric = true
    computed = { n: nums.length, stats: numericStats(nums), bins: hist.counts.length, binWidth: hist.width ?? null, column: col }
  } else if (kind === 'scatter') {
    const points = []
    for (const row of rows) {
      const x = toNumber(row?.[xCol]), y = toNumber(row?.[yCol])
      if (x !== null && y !== null) points.push({ x, y })
    }
    const maxPts = 800
    const sampled = points.length > maxPts ? points.filter((_, i) => i % Math.ceil(points.length / maxPts) === 0) : points
    series = sampled; xLabel = prettyLabel(xCol); yLabel = prettyLabel(yCol || '')
    xNumeric = true
    computed = { n: points.length, pearson: pearson(points.map(p => p.x), points.map(p => p.y)), plotted: sampled.length }
  } else if (kind === 'line') {
    const items = aggregate(rows, { groupBy: xCol, value: yCol, agg })
    items.sort((a, b) => {
      const na = toNumber(a.x), nb = toNumber(b.x)
      if (na !== null && nb !== null) return na - nb
      return String(a.x).localeCompare(String(b.x), 'zh')
    })
    series = items.filter(i => i.y !== null).slice(0, 200)
    xNumeric = series.length > 0 && series.every(p => toNumber(p.x) !== null)
    xLabel = prettyLabel(xCol)
    yLabel = yCol ? (prettyLabel(yCol) + ' ' + (AGG_ZH[agg] || agg)) : '计数'
    yInteger = !yCol || agg === 'count'
    computed = { nGroups: series.length, agg: yCol ? agg : 'count' }
  } else {
    const groupBy = spec.groupBy || xCol
    const items = aggregate(rows, { groupBy, value: yCol, agg })
    series = items.filter(i => i.y !== null).slice(0, 30)
    xLabel = prettyLabel(groupBy)
    yLabel = yCol ? (prettyLabel(yCol) + ' ' + (AGG_ZH[agg] || agg)) : '计数'
    yInteger = !yCol || agg === 'count'
    computed = { nGroups: series.length, agg: yCol ? agg : 'count' }
  }
  const svg = renderSvgChart({ type: kind, title, xLabel, yLabel, series, yInteger, xNumeric, edges })
  return {
    id, type: kind, title, x: xCol, y: yCol,
    groupBy: spec.groupBy || null, agg, note: spec.note || '', xLabel, yLabel,
    series, computed, svg, version: 1, createdAt: new Date().toISOString(),
  }
}

const PALETTE = ['#1F6B5C', '#2F80A8', '#C47A2C', '#8B4D9A', '#B94A48', '#4A7C59']
const FONT = 'Noto Sans CJK SC, Noto Sans SC, Source Han Sans SC, WenQuanYi Micro Hei, Noto Serif CJK SC, DejaVu Sans, Arial, sans-serif'

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function text(x, y, content, opts = {}) {
  const anchor = opts.anchor || 'middle'
  const size = opts.size || 12
  const fill = opts.fill || '#333'
  const weight = opts.weight ? ' font-weight="' + opts.weight + '"' : ''
  const transform = opts.transform ? ' transform="' + opts.transform + '"' : ''
  return '<text x="' + x + '" y="' + y + '" text-anchor="' + anchor + '" font-size="' + size + '" fill="' + fill + '"' + weight + transform + ' font-family="' + FONT + '">' + escapeXml(content) + '</text>'
}

function renderSvgChart({ type, title, xLabel, yLabel, series, yInteger, xNumeric, edges }) {
  const width = 720, height = 440
  const margin = { top: 50, right: 32, bottom: 70, left: 76 }
  const innerW = width - margin.left - margin.right
  const innerH = height - margin.top - margin.bottom
  const color = PALETTE[0]
  const left = margin.left, right = margin.left + innerW, top = margin.top, bottom = margin.top + innerH
  if (!series.length) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">'
      + '<rect width="100%" height="100%" fill="#fff"/>'
      + text(width / 2, height / 2, '无可用数据', { fill: '#666', size: 14 }) + '</svg>'
  }
  let body = ''
  let annotation = ''

  const drawYAxis = (axis) => {
    let out = ''
    for (const v of axis.ticks) {
      const y = bottom - ((v - axis.min) / (axis.max - axis.min || 1)) * innerH
      if (v !== axis.min) out += '<line x1="' + left + '" y1="' + y.toFixed(2) + '" x2="' + right + '" y2="' + y.toFixed(2) + '" stroke="#e3e3e3" stroke-width="1"/>'
      out += '<line x1="' + (left - 5) + '" y1="' + y.toFixed(2) + '" x2="' + left + '" y2="' + y.toFixed(2) + '" stroke="#333" stroke-width="1"/>'
      out += text((left - 9).toFixed(2), (y + 4).toFixed(2), formatTick(v, axis.step), { anchor: 'end', size: 11, fill: '#444' })
    }
    return out
  }
  const drawNumericX = (axis, ticks) => {
    let out = ''
    for (const v of ticks) {
      const x = left + ((v - axis.min) / (axis.max - axis.min || 1)) * innerW
      out += '<line x1="' + x.toFixed(2) + '" y1="' + bottom + '" x2="' + x.toFixed(2) + '" y2="' + (bottom + 5) + '" stroke="#333" stroke-width="1"/>'
      out += text(x.toFixed(2), bottom + 19, formatTick(v, axis.step ?? (ticks.length > 1 ? ticks[1] - ticks[0] : 1)), { size: 11, fill: '#444' })
    }
    return out
  }
  const drawCategoryX = (labels) => {
    const n = labels.length
    const slot = innerW / n
    const longest = Math.max(...labels.map(l => String(l).length))
    const rotate = longest * 11 > slot * 0.95
    let out = ''
    if (rotate) margin.bottom = 96
    labels.forEach((lab, i) => {
      const x = left + (i + 0.5) * slot
      const s = String(lab)
      const shown = s.length > 14 ? s.slice(0, 13) + '…' : s
      out += '<line x1="' + x.toFixed(2) + '" y1="' + bottom + '" x2="' + x.toFixed(2) + '" y2="' + (bottom + 5) + '" stroke="#333" stroke-width="1"/>'
      if (rotate) out += text(x.toFixed(2), bottom + 16, shown, { anchor: 'end', size: 11, fill: '#444', transform: 'rotate(-35 ' + x.toFixed(2) + ' ' + (bottom + 16) + ')' })
      else out += text(x.toFixed(2), bottom + 20, shown, { size: 12, fill: '#333' })
    })
    return { svg: out, rotate }
  }

  if (type === 'scatter') {
    const xs = series.map(p => p.x), ys = series.map(p => p.y)
    const xa = niceAxis(Math.min(...xs), Math.max(...xs), { targetTicks: 7 })
    const ya = niceAxis(Math.min(...ys), Math.max(...ys), { targetTicks: 6 })
    const sx = (v) => left + ((v - xa.min) / (xa.max - xa.min)) * innerW
    const sy = (v) => bottom - ((v - ya.min) / (ya.max - ya.min)) * innerH
    body += drawYAxis(ya) + drawNumericX(xa, xa.ticks)
    for (const p of series) body += '<circle cx="' + sx(p.x).toFixed(2) + '" cy="' + sy(p.y).toFixed(2) + '" r="4" fill="' + color + '" fill-opacity="0.72" stroke="#ffffff" stroke-width="0.8"/>'
  } else if (type === 'hist') {
    const e = edges && edges.length > 1 ? edges : [0, 1]
    const counts = series.map(p => Number(p.y) || 0)
    const ya = niceAxis(0, Math.max(...counts, 1), { integer: true, minZero: true, targetTicks: 6 })
    const x0 = e[0], x1 = e[e.length - 1]
    const sx = (v) => left + ((v - x0) / (x1 - x0 || 1)) * innerW
    const sy = (v) => bottom - ((v - ya.min) / (ya.max - ya.min)) * innerH
    body += drawYAxis(ya)
    const step = e.length > 13 ? Math.ceil((e.length - 1) / 10) : 1
    const ticks = e.filter((_, i) => i % step === 0)
    body += drawNumericX({ min: x0, max: x1, step: (e[1] - e[0]) * step }, ticks)
    series.forEach((p) => {
      const xa = sx(p.x0), xb = sx(p.x1)
      const y = sy(p.y)
      body += '<rect x="' + xa.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + Math.max(xb - xa, 0.5).toFixed(2) + '" height="' + Math.max(sy(0) - y, 0).toFixed(2) + '" fill="' + color + '" fill-opacity="0.85" stroke="#ffffff" stroke-width="1"/>'
    })
  } else if (type === 'line' && xNumeric) {
    const xs = series.map(p => toNumber(p.x)), ys = series.map(p => p.y)
    const xa = niceAxis(Math.min(...xs), Math.max(...xs), { targetTicks: 7 })
    const ylo = Math.min(...ys), yhi = Math.max(...ys)
    const ya = niceAxis(ylo, yhi, { integer: yInteger, targetTicks: 6, minZero: yInteger && ylo >= 0 })
    const sx = (v) => left + ((v - xa.min) / (xa.max - xa.min)) * innerW
    const sy = (v) => bottom - ((v - ya.min) / (ya.max - ya.min || 1)) * innerH
    body += drawYAxis(ya) + drawNumericX(xa, xa.ticks)
    const pts = series.map(p => sx(toNumber(p.x)).toFixed(2) + ',' + sy(p.y).toFixed(2)).join(' ')
    body += '<polyline fill="none" stroke="' + color + '" stroke-width="2.2" points="' + pts + '"/>'
    series.forEach((p) => { body += '<circle cx="' + sx(toNumber(p.x)).toFixed(2) + '" cy="' + sy(p.y).toFixed(2) + '" r="3.5" fill="' + color + '"/>' })
  } else {
    // bar, or line with categorical x
    const ys = series.map(p => Number(p.y) || 0)
    const ylo = Math.min(...ys, 0), yhi = Math.max(...ys, 0)
    const ya = niceAxis(ylo, yhi, { integer: yInteger, targetTicks: 6, minZero: ylo >= 0, maxZero: yhi <= 0 })
    const sy = (v) => bottom - ((v - ya.min) / (ya.max - ya.min || 1)) * innerH
    const zeroY = sy(0)
    body += drawYAxis(ya)
    const cat = drawCategoryX(series.map(p => p.x))
    if (type === 'line') {
      const n = series.length
      const sx = (i) => left + (n === 1 ? innerW / 2 : ((i + 0.5) / n) * innerW)
      const pts = series.map((p, i) => sx(i).toFixed(2) + ',' + sy(p.y).toFixed(2)).join(' ')
      body += '<polyline fill="none" stroke="' + color + '" stroke-width="2.2" points="' + pts + '"/>'
      series.forEach((p, i) => { body += '<circle cx="' + sx(i).toFixed(2) + '" cy="' + sy(p.y).toFixed(2) + '" r="3.5" fill="' + color + '"/>' })
    } else {
      const n = series.length
      const slot = innerW / n
      const gap = 0.3
      series.forEach((p, i) => {
        const x = left + i * slot + slot * gap / 2
        const y = sy(p.y)
        const hgt = Math.abs(zeroY - y)
        body += '<rect x="' + x.toFixed(2) + '" y="' + Math.min(y, zeroY).toFixed(2) + '" width="' + (slot * (1 - gap)).toFixed(2) + '" height="' + Math.max(hgt, 0.5).toFixed(2) + '" fill="' + color + '" fill-opacity="0.9"/>'
      })
    }
    body += cat.svg
  }

  // axes on top of grid/bars
  body += '<line x1="' + left + '" y1="' + bottom + '" x2="' + right + '" y2="' + bottom + '" stroke="#333" stroke-width="1.2"/>'
  body += '<line x1="' + left + '" y1="' + top + '" x2="' + left + '" y2="' + bottom + '" stroke="#333" stroke-width="1.2"/>'

  const xLabelY = height - 14
  const midY = top + innerH / 2
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">'
    + '<rect width="100%" height="100%" fill="#ffffff"/>'
    + text(width / 2, 30, title, { size: 16, weight: 600, fill: '#1a1a1a' })
    + text(left + innerW / 2, xLabelY, xLabel, { size: 13, fill: '#222' })
    + text(20, midY, yLabel, { size: 13, fill: '#222', transform: 'rotate(-90 20 ' + midY + ')' })
    + body + annotation
    + '</svg>'
}

export function profileToPromptText(profile, fileMeta = {}) {
  const lines = []
  lines.push('文件：' + (fileMeta.fileName || '未命名') + '；类型：' + (fileMeta.kind || '') + '；行数：' + profile.rowCount + '；列数：' + profile.colCount)
  if (fileMeta.encoding) lines.push('文本编码：' + fileMeta.encoding + '；分隔符：' + (fileMeta.delimiter || ''))
  if (fileMeta.activeSheet) lines.push('工作表：' + fileMeta.activeSheet)
  lines.push('列概况：')
  for (const col of profile.columns) {
    if (col.type === 'numeric') {
      const s = col.stats || {}
      lines.push('- ' + col.name + ' [数值] 非缺失=' + s.count + ' 缺失率=' + col.missingRate + ' 均值=' + s.mean + ' 标准差=' + s.std + ' 最小=' + s.min + ' 中位=' + s.median + ' 最大=' + s.max)
    } else {
      const top = (col.counts?.top || []).map(t => t.value + '(' + t.count + ')').join(', ')
      lines.push('- ' + col.name + ' [类别] 唯一值=' + (col.counts?.unique ?? 0) + ' 缺失率=' + col.missingRate + ' 高频：' + top)
    }
  }
  if (profile.correlations?.length) {
    lines.push('数值列 Pearson 相关（已计算）：')
    for (const c of profile.correlations.slice(0, 10)) lines.push('- ' + c.a + ' vs ' + c.b + ': r=' + c.r + ' (n=' + c.n + ')')
  }
  return lines.join('\n')
}

export function extractJsonObject(text) {
  if (!text) return null
  const trimmed = String(text).trim()
  try { return JSON.parse(trimmed) } catch { /* ignore */ }
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) { try { return JSON.parse(fence[1].trim()) } catch { /* ignore */ } }
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) { try { return JSON.parse(trimmed.slice(start, end + 1)) } catch { /* ignore */ } }
  return null
}

export { TEXT_ENCODINGS, toNumber, normalizeEncodingName }

