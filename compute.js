/**
 * Host-side data parsing, profiling, aggregation and query dispatch.
 * All numeric results shown to the user come from these functions, not from the LLM.
 * Charts are rendered in the browser (src/chart.js); this file only produces series data.
 */

import { createHash } from 'node:crypto'
import chardet from 'chardet'
import iconv from 'iconv-lite'
import Papa from 'papaparse'
// SheetJS 随插件内置（vendor/），不走 npm 依赖：0.19 起上游只发 CDN tarball，
// 写成 dependencies 会被 pnpm 判为 exotic 子依赖而拒绝安装。见 vendor/xlsx-0.20.3/README.md
import * as XLSX from './vendor/xlsx-0.20.3/xlsx.mjs'
import * as stats from './stats.js'
import { runCustomScript, CUSTOM_TIMEOUT_MS } from './sandbox.js'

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

/**
 * 采样检测编码。chardet 在「少量中文 + 大量 ASCII」的小样本上会把 UTF-8 误判成
 * windows-1252 / ISO-8859-1，结果是列名整体变成乱码、后续每条查询都报「列不存在」。
 * UTF-8 是合法字节序列的唯一自校验编码，能严格解码就直接认 UTF-8，误判率远低于猜。
 */
function isStrictUtf8(bytes) {
  if (!bytes || !bytes.length) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bytes))
    return true
  } catch {
    return false
  }
}

export function detectEncoding(bytes) {
  let detected = null
  try {
    detected = chardet.detect(bytes)
  } catch {
    detected = null
  }
  const strictUtf8 = isStrictUtf8(bytes)
  const rawName = typeof detected === 'string'
    ? detected
    : (detected && (detected.name || detected.encoding)) || null
  const confidence = detected && typeof detected.confidence === 'number' ? detected.confidence : (rawName ? 0.5 : 0)
  if (strictUtf8) {
    // 能严格按 UTF-8 解码说明字节序列自洽；此时即便 chardet 猜别的编码也不采用
    const overridden = rawName ? normalizeEncodingName(rawName) !== 'UTF-8' : false
    return { encoding: 'UTF-8', confidence: Math.max(confidence, 0.9), raw: rawName, overridden }
  }
  if (!rawName) return { encoding: 'UTF-8', confidence: 0, raw: null, overridden: false }
  return { encoding: normalizeEncodingName(rawName), confidence, raw: rawName, overridden: false }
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

/**
 * 日期单元格默认按 m/d/yy 之类的本地格式输出（"3/1/26"），日月顺序无法判断，
 * 类型判定与模型都读不懂。这里把日期格式的单元格统一改成 ISO 格式后再取值。
 */
function normalizeDateCells(sheet) {
  for (const addr of Object.keys(sheet)) {
    if (addr.startsWith('!')) continue
    const cell = sheet[addr]
    if (!cell || (cell.t !== 'd' && cell.t !== 'n')) continue
    const isDate = cell.t === 'd' || (typeof cell.z === 'string' && (() => {
      try { return XLSX.SSF.is_date(cell.z) } catch { return false }
    })())
    if (isDate) { cell.z = 'yyyy-mm-dd hh:mm:ss'; delete cell.w }
  }
}

function sheetToRows(sheet) {
  normalizeDateCells(sheet)
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false, dateNF: 'yyyy-mm-dd hh:mm:ss' })
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      const value = row[key]
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} 00:00:00$/.test(value)) row[key] = value.slice(0, 10)
    }
  }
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

// maxRows 是预留参数（分块解析尚未实现）：当前调用方都不传，整份文件一次性解析。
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
  if (!encoding && detected.overridden) {
    warnings.push('采样检测曾判为 ' + detected.raw + '，但字节可严格按 UTF-8 解码，已按 UTF-8 读取；若出现乱码可显式指定 encoding')
  }
  // 用户手动指定编码时：与采样结果不一致、或解码出大量替换字符，都说明很可能选错了。
  // 乱码本身不会抛错，以前 warnings 为空，界面只能干瞪眼。
  if (encoding) {
    const requested = normalizeEncodingName(encoding)
    if (detected.encoding && requested !== detected.encoding) {
      const conf = typeof detected.confidence === 'number'
        ? '，置信度 ' + Math.round(detected.confidence * 100) + '%'
        : ''
      warnings.push('你指定了 ' + requested + '，但采样检测更像 ' + detected.encoding + conf + '。若预览出现乱码，请改回检测编码或另选')
    }
  }
  const text = decodeText(buf, enc)
  const replacementCount = (text.match(/\uFFFD/g) || []).length
  if (replacementCount > 0) {
    warnings.push('按 ' + enc + ' 解码时出现了 ' + replacementCount + ' 处无法识别的字符（\uFFFD）。编码很可能不对，请换一种编码重新预览')
  }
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

// Values people really use for "no measurement". Treated as missing, not as text.
const MISSING_TOKENS = new Set([
  '', '-', '--', '—', '–', '/', '?', '.', 'na', 'n/a', 'nan', 'null', 'none', 'nil',
  '未测', '未检测', '未测出', '空', '无', '缺失', '待测',
])

const DATE_PATTERNS = [
  /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/,
  /^\d{4}年\d{1,2}月(?:\d{1,2}日)?$/,
  /^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/,
]

function isEmptyValue(value) {
  return value === null || value === undefined || String(value).trim() === ''
}

function looksLikeDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime())
  const s = String(value ?? '').trim()
  if (!s) return false
  return DATE_PATTERNS.some(re => re.test(s))
}

function toTimestamp(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (!looksLikeDate(value)) return null
  const normalized = String(value).trim()
    .replace(/年|月/g, '-')
    .replace(/日/g, '')
    .replace(/\./g, '-')
    .replace(/\//g, '-')
    .replace(/^(\d{1,2})-(\d{1,2})-(\d{4})$/, '$3-$1-$2')
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Parse a cell to a number, accepting the notations that actually show up in lab
 * spreadsheets: unit suffixes ("12.3 g"), mean±SD ("12.3±0.2"), below-detection
 * ("<0.01"), thousands separators, full-width digits, accounting parentheses.
 * Anything that does not start with a number is NOT numeric — otherwise "S01"
 * would silently become 1.
 */
function toNumber(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value instanceof Date) return null
  let s = String(value).trim()
  if (!s) return null
  if (looksLikeDate(s)) return null
  // full-width digits and punctuation -> ASCII
  s = s.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[．]/g, '.')
    .replace(/[，]/g, ',')
    .replace(/[＋]/g, '+')
    .replace(/[－−]/g, '-')
  if (MISSING_TOKENS.has(s.toLowerCase())) return null
  // currency / comparator prefixes: "$1,234", "<0.01", "≤0.5", ">99"
  s = s.replace(/^[¥$€£\s]+/, '').replace(/^[<>≤≥]=?\s*/, '')
  let negative = false
  const paren = s.match(/^\((.*)\)$/)
  if (paren) { negative = true; s = paren[1].trim() }
  // anchored: the value must begin with a number; trailing text (unit, ±SD, %)
  // is ignored, leading text makes the cell non-numeric.
  const m = s.match(/^[-+]?[\d][\d,\s]*(?:\.\d+)?(?:[eE][-+]?\d+)?/)
  if (!m) return null
  const n = Number(m[0].replace(/[,\s]/g, ''))
  if (!Number.isFinite(n)) return null
  return negative ? -n : n
}

const COLUMN_TYPES = ['numeric', 'categorical', 'date']

// A column is numeric when numbers dominate, not when they are the only thing present:
// research tables routinely leave 10–40% of a numeric column as "未测" / "NA".
function inferColumnType(values) {
  let num = 0, date = 0, text = 0, nonEmpty = 0
  for (const v of values.slice(0, 500)) {
    if (isEmptyValue(v)) continue
    nonEmpty += 1
    if (looksLikeDate(v)) date += 1
    else if (toNumber(v) !== null) num += 1
    else text += 1
  }
  if (nonEmpty === 0) return 'empty'
  if (date / nonEmpty >= 0.6) return 'date'
  if (num >= 2 && num / nonEmpty >= 0.5) return 'numeric'
  return 'categorical'
}

export function detectColumnTypes(columns, rows) {
  return columns.map(col => ({ name: col, type: inferColumnType(rows.map(r => r?.[col])) }))
}

export function sanitizeTypeOverrides(overrides) {
  if (!overrides || typeof overrides !== 'object') return {}
  const out = {}
  for (const [name, type] of Object.entries(overrides)) {
    const value = String(type || '').trim()
    if (COLUMN_TYPES.includes(value)) out[String(name)] = value
  }
  return out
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

function dateStats(stamps) {
  if (!stamps.length) return { count: 0, min: null, max: null, spanDays: null }
  const sorted = [...stamps].sort((a, b) => a - b)
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  return {
    count: sorted.length,
    min: new Date(min).toISOString().slice(0, 10),
    max: new Date(max).toISOString().slice(0, 10),
    spanDays: Math.round(((max - min) / 86400000) * 10) / 10,
  }
}

/**
 * Profile every column. `opts.typeOverrides` lets the model or the user force a
 * column type — the automatic inference is a guess and used to be able to hide a
 * numeric column (and its correlations) behind a single bad threshold.
 */
export function profileDataset(columns, rows, opts = {}) {
  const overrides = sanitizeTypeOverrides(opts.typeOverrides)
  const colProfiles = []
  const numericCols = []
  const dateCols = []
  for (const col of columns) {
    const values = rows.map(r => r?.[col])
    const detectedType = inferColumnType(values)
    const declaredType = overrides[col] || null
    const type = declaredType || detectedType
    const missing = values.filter(isEmptyValue).length
    const entry = {
      name: col, type, detectedType, declaredType: declaredType || undefined,
      missing, nonEmpty: values.length - missing,
      missingRate: rows.length ? round(missing / rows.length, 4) : 0,
    }
    if (type === 'numeric') {
      const nums = []
      const bad = []
      for (const v of values) {
        if (isEmptyValue(v)) continue
        const n = toNumber(v)
        if (n === null) { if (bad.length < 3 && !bad.includes(String(v))) bad.push(String(v)); continue }
        nums.push(n)
      }
      entry.stats = numericStats(nums)
      entry.excluded = values.length - missing - nums.length
      if (entry.excluded > 0) entry.excludedExamples = bad
      numericCols.push(col)
    } else if (type === 'date') {
      const stamps = []
      for (const v of values) {
        if (isEmptyValue(v)) continue
        const ms = toTimestamp(v)
        if (ms !== null) stamps.push(ms)
      }
      entry.dates = dateStats(stamps)
      dateCols.push(col)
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
    dateColumns: dateCols,
    categoricalColumns: colProfiles.filter(c => c.type === 'categorical').map(c => c.name),
    typeOverrides: overrides,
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

function histogram(nums, bins = 8, { exact = false } = {}) {
  if (!nums.length) return { counts: [], edges: [] }
  const min = Math.min(...nums), max = Math.max(...nums)
  // 箱数照模型的意思来：只保底 2 个，不再封顶（上限只会让长尾细节被抹平）
  const target = Math.max(2, Math.floor(bins || 8))
  if (min === max) {
    const axis = niceAxis(min - 1, max + 1, { targetTicks: 5 })
    return { counts: [nums.length], edges: [axis.min, axis.max], axis }
  }
  // 显式指定 bins 时严格按请求箱数等宽划分，不再用 nice 步长悄悄加箱。
  if (exact) {
    const width = (max - min) / target
    const edges = Array.from({ length: target + 1 }, (_, i) => round(min + i * width, 10))
    edges[target] = max
    const counts = Array(target).fill(0)
    for (const v of nums) {
      let idx = Math.floor((v - min) / width + 1e-9)
      if (idx >= target) idx = target - 1
      if (idx < 0) idx = 0
      counts[idx] += 1
    }
    return { counts, edges, width }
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
  return items
}

const SORT_MODES = ['value', 'category', 'order']

/**
 * Ordering is the model's call, not the host's: sorting every bar chart by value
 * used to scramble ordered factors (低/中/高 became 中, 低, 高).
 */
function sortItems(items, mode, order) {
  if (mode === 'category') {
    return [...items].sort((a, b) => {
      const na = toNumber(a.x), nb = toNumber(b.x)
      if (na !== null && nb !== null) return na - nb
      return String(a.x).localeCompare(String(b.x), 'zh')
    })
  }
  if (mode === 'order' && Array.isArray(order) && order.length) {
    const pos = new Map(order.map((v, i) => [String(v), i]))
    return [...items].sort((a, b) => {
      const ia = pos.has(String(a.x)) ? pos.get(String(a.x)) : Number.MAX_SAFE_INTEGER
      const ib = pos.has(String(b.x)) ? pos.get(String(b.x)) : Number.MAX_SAFE_INTEGER
      if (ia !== ib) return ia - ib
      return String(a.x).localeCompare(String(b.x), 'zh')
    })
  }
  return [...items].sort((a, b) => {
    if (typeof a.y === 'number' && typeof b.y === 'number') return b.y - a.y
    return String(a.x).localeCompare(String(b.x), 'zh')
  })
}

/**
 * 折线图横轴顺序：默认按数值/类名进程排（时间序列、剂量梯度）。
 * 但 sort:"order" + order 数组是明确的「按这个顺序」，必须遵守——
 * 误差棒/柱状改成折线、且用户要求保留原类别顺序时就靠这条。
 */
function orderLineCategories(items, sortMode, order, warnings, { sortExplicit = false } = {}) {
  if (sortMode === 'order') {
    if (Array.isArray(order) && order.length) {
      return { items: sortItems(items, 'order', order), sort: 'order' }
    }
    warnings.push('折线图 sort 为 order，但未提供 order 数组，已按横轴顺序排列')
  } else if (sortMode === 'category' && sortExplicit) {
    return { items: sortItems(items, 'category', order), sort: 'category' }
  } else if (sortMode === 'value' && sortExplicit) {
    // 显式要求 value 时才提示：默认值也是 value（柱状图口径），不能每次折线图都刷一条警告
    warnings.push('折线图不按数值排序（会打乱横轴进程）；已按横轴顺序排列。若要固定类目顺序，请用 sort:"order" 并给出 order 数组')
  }
  const ordered = [...items].sort((a, b) => {
    const na = toNumber(a.x), nb = toNumber(b.x)
    if (na !== null && nb !== null) return na - nb
    return String(a.x).localeCompare(String(b.x), 'zh')
  })
  return { items: ordered, sort: 'category' }
}

export const CHART_TYPES = ['bar', 'line', 'scatter', 'hist', 'boxplot', 'errorbar', 'heatmap']
export const AGGREGATIONS = ['count', 'mean', 'sum', 'median', 'min', 'max']
// 图表的点数不设上限：数据有多少就画多少。静态 SVG 靠「一个 path 承载全部点」
// 来扛住几万个点，所以不再有「超过 N 就截断/抽样」的门槛——那会让人把半张图
// 当成全貌。这里只保留「根本没数据」这类硬门槛。
const ERROR_KINDS = ['sd', 'se', 'ci95']
const ERROR_KIND_ZH = { sd: '标准差', se: '标准误', ci95: '95%置信区间' }

function xCompare(a, b) {
  const na = toNumber(a), nb = toNumber(b)
  if (na !== null && nb !== null) return na - nb
  return String(a).localeCompare(String(b), 'zh')
}

function normalizeLog(value) {
  if (value === true) return { x: false, y: true }
  if (value === null || value === undefined || value === false) return { x: false, y: false }
  const s = String(value).toLowerCase()
  return { x: s.includes('x'), y: s.includes('y') }
}

// Tukey 箱线：须线延伸到 1.5×IQR 内的极值，之外的点单独列出；分位数用线性插值。
function boxStats(key, nums) {
  const s = [...nums].sort((a, b) => a - b)
  const q1 = quantile(s, 0.25)
  const median = quantile(s, 0.5)
  const q3 = quantile(s, 0.75)
  const iqr = q3 - q1
  const lowFence = q1 - 1.5 * iqr
  const highFence = q3 + 1.5 * iqr
  const inside = s.filter(v => v >= lowFence && v <= highFence)
  const outliers = s.filter(v => v < lowFence || v > highFence)
  return {
    x: key,
    min: round(inside.length ? inside[0] : s[0], 6),
    q1: round(q1, 6),
    median: round(median, 6),
    q3: round(q3, 6),
    max: round(inside.length ? inside[inside.length - 1] : s[s.length - 1], 6),
    outliers: outliers.slice(0, 50).map(v => round(v, 6)),
    outlierCount: outliers.length,
    n: s.length,
  }
}

function groupNumbers(rows, groupCol, valueCol) {
  const buckets = new Map()
  for (const row of rows) {
    const v = toNumber(row?.[valueCol])
    if (v === null) continue
    const key = groupCol ? (cellText(row?.[groupCol]) || '（缺失）') : valueCol
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(v)
  }
  return buckets
}

/**
 * 用「已经算好的点」画图。自定义脚本返回的序列走这条路：宿主不去重新聚合原始行，
 * 因为那些点本身就是脚本算出来的结果，重算只会得到另一个东西。
 */
function buildPrecomputedChart(spec, kind) {
  if (kind !== 'line' && kind !== 'bar') {
    throw new Error('自定义计算算出的序列只能画成 line 或 bar（其他图型要用原始数据行）')
  }
  const toPoints = (list) => {
    const out = []
    for (const p of Array.isArray(list) ? list : []) {
      let x, y
      if (Array.isArray(p)) { x = p[0]; y = p[1] } else if (p && typeof p === 'object') { x = p.x; y = p.y } else continue
      const num = Number(y)
      if (x === undefined || x === null || !Number.isFinite(num)) continue
      out.push({ x: typeof x === 'number' ? x : String(x), y: num })
    }
    return out
  }
  const list = Array.isArray(spec.seriesList) && spec.seriesList.length
    ? spec.seriesList.map((s, i) => ({ name: String((s && s.name) || ('序列' + (i + 1))), points: toPoints(s && s.points) })).filter(s => s.points.length)
    : [{ name: String(spec.seriesName || spec.title || '序列'), points: toPoints(spec.points) }]
  if (!list.length || !list[0].points.length) throw new Error('这张图没有可用的数据点')
  const isMulti = list.length > 1
  const warnings = []
  if (spec.x || spec.y || spec.agg) warnings.push('这组点来自自定义计算，x/y/agg 不参与计算（点已经算好了）')
  return {
    id: spec.id || ('chart-' + Date.now()),
    type: kind,
    title: spec.title || '图表',
    x: null, y: null, groupBy: null, agg: null, sort: undefined,
    log: normalizeLog(spec.log), err: undefined,
    note: spec.note || '',
    xLabel: String(spec.xLabel || ''),
    yLabel: String(spec.yLabel || (isMulti ? '' : list[0].name)),
    warnings,
    series: isMulti ? [] : list[0].points,
    groups: null,
    multi: isMulti ? list.map(s => ({ name: s.name, data: s.points })) : null,
    computed: {
      source: 'custom',
      seriesCount: list.length,
      points: list.reduce((a, s) => a + s.points.length, 0),
      fromIndex: spec.customIndex === undefined ? null : spec.customIndex,
      seriesName: isMulti ? null : list[0].name,
    },
    version: 1,
    createdAt: new Date().toISOString(),
  }
}

export function buildChart(spec, columns, rows) {
  if (!Array.isArray(columns) || !columns.length) throw new Error('没有可用列')
  const type = String(spec.type || 'bar').toLowerCase()
  const kind = type === 'histogram' ? 'hist' : type
  if (!CHART_TYPES.includes(kind)) throw new Error('不支持的图表类型：' + (spec.type || '（空）') + '，可用：' + CHART_TYPES.join('/'))

  // 已经算好的点（自定义脚本的产出）直接画，不再回到原始行重算。
  if ((Array.isArray(spec.points) && spec.points.length) || (Array.isArray(spec.seriesList) && spec.seriesList.length)) {
    return buildPrecomputedChart(spec, kind)
  }

  // The model supplies column names, and hallucinated names used to silently collapse
  // into a single "missing" group with the invented label as the title. Fail loudly instead.
  const columnSet = new Set(columns)
  const pick = (value, role) => {
    if (value === null || value === undefined) return null
    const name = String(value).trim()
    if (!name) return null
    if (!columnSet.has(name)) throw new Error(role + '「' + name + '」不在数据列中')
    return name
  }
  const specX = pick(spec.x, 'X 轴列')
  // y 允许传数组（宽表多系列），此时不按单列校验，逐个在下面校验。
  const specY = Array.isArray(spec.y) ? null : pick(spec.y, 'Y 轴列')
  const specGroup = pick(spec.groupBy, '分组列')

  // Every fallback below is reported back instead of applied quietly: a silently
  // degraded chart makes the model reason on top of a figure it did not ask for.
  const warnings = []
  const title = spec.title || '图表'
  if (!specX && !specGroup && kind !== 'hist' && kind !== 'heatmap') {
    warnings.push('未指定 X 轴列，已用第一列「' + columns[0] + '」')
  }
  const xCol = specX || specGroup || columns[0]
  const yList = Array.isArray(spec.y)
    ? spec.y.map((v, i) => pick(v, 'Y 轴列 ' + (i + 1))).filter(Boolean)
    : (specY ? [specY] : [])
  const seriesByCol = pick(spec.seriesBy, '长表分组列')
  // 多系列：y 传数组（宽表），或给 seriesBy（长表），bar/line 都支持。
  const useMulti = (kind === 'line' || kind === 'bar') && (yList.length > 1 || Boolean(seriesByCol))
  if (yList.length > 1 && kind !== 'line' && kind !== 'bar') {
    warnings.push('多列 Y 只支持 line/bar，已改用第一列「' + yList[0] + '」')
  }
  const yCol = yList.length === 1 ? yList[0] : (useMulti ? null : (yList[0] || specY))
  const logAxis = normalizeLog(spec.log)
  const aggDeclared = spec.agg === undefined || spec.agg === null ? null : String(spec.agg)
  const agg = AGGREGATIONS.includes(aggDeclared) ? aggDeclared : (yCol || useMulti ? 'mean' : 'count')
  if (aggDeclared && !AGGREGATIONS.includes(aggDeclared)) {
    warnings.push('聚合方式「' + aggDeclared + '」不支持，已改用 ' + agg + '（可用：' + AGGREGATIONS.join('/') + '）')
  }
  const sortExplicit = spec.sort !== undefined && spec.sort !== null
  const sortModeRaw = sortExplicit ? String(spec.sort) : 'value'
  const sortMode = SORT_MODES.includes(sortModeRaw) ? sortModeRaw : 'value'
  if (sortExplicit && !SORT_MODES.includes(sortModeRaw)) {
    warnings.push('排序方式「' + sortModeRaw + '」不支持，已按数值降序（可用：' + SORT_MODES.join('/') + '）')
  }
  const id = spec.id || ('chart-' + Date.now())
  let series = [], xLabel = xCol || '', yLabel = '', computed = {}
  let yInteger = false, xNumeric = false, edges = null
  let groups = null
  let multi = null
  let errKind = null
  if (kind === 'hist') {
    const col = specX || yCol || xCol
    const nums = rows.map(r => toNumber(r?.[col])).filter(v => v !== null)
    if (!nums.length) throw new Error('列「' + col + '」没有可用的数值，无法绘制直方图')
    const autoBins = Math.max(5, Math.ceil(Math.sqrt(nums.length)))
    const requestedBins = Number(spec.bins)
    const hasRequestedBins = Number.isFinite(requestedBins) && requestedBins > 0
    const targetBins = hasRequestedBins ? Math.floor(requestedBins) : autoBins
    const hist = histogram(nums, targetBins, { exact: hasRequestedBins })
    edges = hist.edges
    series = hist.counts.map((c, i) => ({ x0: edges[i], x1: edges[i + 1], y: c }))
    xLabel = prettyLabel(col); yLabel = '频数'
    yInteger = true; xNumeric = true
    const skipped = rows.length - nums.length
    if (skipped > 0) warnings.push('有 ' + skipped + ' 行在「' + col + '」上没有可解析的数值，未计入直方图')
    if (hasRequestedBins && hist.counts.length !== targetBins) {
      warnings.push('请求分箱 ' + targetBins + '，实际画出 ' + hist.counts.length + ' 个箱')
    }
    computed = { n: nums.length, stats: numericStats(nums), bins: hist.counts.length, binWidth: hist.width ?? null, column: col, requestedBins: hasRequestedBins ? targetBins : null }
  } else if (kind === 'scatter') {
    if (!yCol) throw new Error('散点图需要同时指定 X 与 Y 数值列')
    // A categorical third column splits the points into one series per group, which is
    // what makes the legend useful for filtering in the interactive view.
    const groupCol = specGroup && specGroup !== xCol && specGroup !== yCol ? specGroup : null
    const points = []
    const buckets = new Map()
    for (const row of rows) {
      const x = toNumber(row?.[xCol]), y = toNumber(row?.[yCol])
      if (x === null || y === null) continue
      points.push({ x, y })
      if (groupCol) {
        const key = String(row?.[groupCol] ?? '').trim() || '（缺失）'
        if (!buckets.has(key)) buckets.set(key, [])
        buckets.get(key).push({ x, y })
      }
    }
    if (!points.length) throw new Error('列「' + xCol + '」与「' + yCol + '」没有可配对的数值')
    // 全部点都画：不再抽样，也不再因为分组多就放弃着色
    series = points; xLabel = prettyLabel(xCol); yLabel = prettyLabel(yCol || '')
    xNumeric = true
    if (groupCol && buckets.size > 1) {
      groups = [...buckets.entries()]
        .map(([name, list]) => ({ name, points: list }))
        .sort((a, b) => b.points.length - a.points.length)
    }
    computed = {
      n: points.length,
      pearson: pearson(points.map(p => p.x), points.map(p => p.y)),
      plotted: points.length,
      sampled: false,
      groupBy: groupCol,
      groupCount: groups ? groups.length : 0,
    }
  } else if (kind === 'boxplot') {
    if (!yCol) throw new Error('箱线图需要指定数值列 y（可再用 x 或 groupBy 分组）')
    const groupCol = specGroup || specX || null
    const buckets = groupNumbers(rows, groupCol, yCol)
    if (!buckets.size) throw new Error('列「' + yCol + '」没有可用的数值')
    const boxes = [...buckets.entries()].map(([key, nums]) => boxStats(key, nums))
    if (groupCol && sortMode === 'category') boxes.sort((a, b) => xCompare(a.x, b.x))
    else boxes.sort((a, b) => b.median - a.median)
    series = boxes
    xLabel = groupCol ? prettyLabel(groupCol) : ''
    yLabel = prettyLabel(yCol)
    xNumeric = false
    const totalN = boxes.reduce((sum, b) => sum + b.n, 0)
    computed = {
      n: totalN, nGroups: boxes.length, column: yCol, groupBy: groupCol || null,
      outlierTotal: boxes.reduce((sum, b) => sum + b.outlierCount, 0),
      medians: boxes.slice(0, 12).map(b => b.x + ': ' + b.median),
    }
  } else if (kind === 'errorbar') {
    if (!yCol) throw new Error('误差棒图需要指定数值列 y（给出 x 或 groupBy 分组）')
    const groupCol = specGroup || specX || yCol
    const declared = spec.err === undefined || spec.err === null ? 'sd' : String(spec.err)
    errKind = ERROR_KINDS.includes(declared) ? declared : 'sd'
    if (spec.err && !ERROR_KINDS.includes(declared)) {
      warnings.push('误差类型「' + declared + '」不支持，已用 sd（可用：' + ERROR_KINDS.join('/') + '）')
    }
    const buckets = groupNumbers(rows, groupCol === yCol ? null : groupCol, yCol)
    if (!buckets.size) throw new Error('列「' + yCol + '」没有可用的数值')
    const bars = []
    for (const [key, nums] of buckets.entries()) {
      if (nums.length < 2) {
        warnings.push('分组「' + key + '」只有 ' + nums.length + ' 个观测，误差无法估计，已略去')
        continue
      }
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length
      const variance = nums.length > 1 ? nums.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (nums.length - 1) : 0
      const sd = Math.sqrt(variance)
      const se = sd / Math.sqrt(nums.length)
      const err = errKind === 'sd' ? sd : (errKind === 'se' ? se : stats.tCritical(0.05, nums.length - 1) * se)
      bars.push({ x: key, y: round(mean, 6), err: round(err, 6), sd: round(sd, 6), n: nums.length })
    }
    if (!bars.length) throw new Error('没有可用的分组（每组至少需要 2 个观测）')
    const ordered = sortMode === 'category' || sortMode === 'order'
      ? sortItems(bars, sortMode, spec.order)
      : [...bars].sort((a, b) => b.y - a.y)
    series = ordered
    xLabel = prettyLabel(groupCol)
    yLabel = prettyLabel(yCol) + ' 均值±' + (ERROR_KIND_ZH[errKind] || errKind)
    computed = {
      nGroups: series.length, err: errKind, n: bars.reduce((sum, b) => sum + b.n, 0),
      values: series.slice(0, 12).map(b => b.x + ': ' + b.y + '±' + b.err),
    }
  } else if (kind === 'heatmap') {
    // 相关矩阵热图：列由模型指定，未指定则取前若干个有足够数值的列。
    const requested = Array.isArray(spec.columns) && spec.columns.length
      ? spec.columns.map((c, i) => pick(c, '热图列 ' + (i + 1))).filter(Boolean)
      : null
    const numericCols = []
    for (const col of (requested || columns)) {
      let count = 0
      for (const row of rows) { if (toNumber(row?.[col]) !== null) count += 1 }
      if (count >= 3) numericCols.push(col)
    }
    const dropped = (requested || columns).filter(c => !numericCols.includes(c))
    if (dropped.length) warnings.push('列 ' + dropped.join('、') + ' 有效数值不足 3 个，已从热图略去')
    if (numericCols.length < 2) throw new Error('热图需要至少两个有数值的列')
    const chosen = numericCols
    if (numericCols.length > 30) warnings.push('可用数值列 ' + numericCols.length + ' 个，热图会画成 ' + numericCols.length + '×' + numericCols.length + ' 的方阵；可用 columns 指定子集')
    const cells = []
    for (const a of chosen) {
      for (const b of chosen) {
        if (a === b) { cells.push({ x: a, y: b, v: 1 }); continue }
        const xs = [], ys = []
        for (const row of rows) {
          const x = toNumber(row?.[a]), y = toNumber(row?.[b])
          if (x === null || y === null) continue
          xs.push(x); ys.push(y)
        }
        const r = pearson(xs, ys)
        cells.push({ x: a, y: b, v: r === null ? null : round(r, 4), n: xs.length })
      }
    }
    series = cells
    xLabel = '列'; yLabel = '列'
    computed = {
      cols: chosen, n: chosen.length, method: 'pearson',
      strongest: cells.filter(c => c.x !== c.y && c.v !== null).sort((p, q) => Math.abs(q.v) - Math.abs(p.v)).slice(0, 3).map(c => c.x + '×' + c.y + ' r=' + c.v),
    }
  } else if (useMulti) {
    // 多系列：先取 X 的全部分类，再按每个 Y 列（或 seriesBy 的每个取值）逐类聚合，
    // 这样各系列共享同一条类目轴，图例才有意义。
    const catAgg = aggregate(rows, { groupBy: xCol, agg: 'count' })
    let categories
    let multiSort = sortMode
    if (kind === 'line') {
      const ordered = orderLineCategories(catAgg, sortMode, spec.order, warnings, { sortExplicit })
      categories = ordered.items.map(item => item.x)
      multiSort = ordered.sort
    } else {
      categories = sortItems(catAgg, sortMode, spec.order).map(item => item.x)
    }
    const entries = []
    if (seriesByCol) {
      const bucketKeys = new Set()
      for (const row of rows) bucketKeys.add(cellText(row?.[seriesByCol]) || '（缺失）')
      const yForSeries = yCol || yList[0] || null
      if (!yForSeries) throw new Error('长表多系列需要指定 y（要统计的数值列）')
      for (const key of bucketKeys) {
        const subset = rows.filter(row => (cellText(row?.[seriesByCol]) || '（缺失）') === key)
        const map = new Map(aggregate(subset, { groupBy: xCol, value: yForSeries, agg }).map(item => [item.x, item.y]))
        entries.push({ name: key, data: categories.map(x => ({ x, y: map.has(x) ? map.get(x) : null })) })
      }
    } else {
      for (const y of yList) {
        const map = new Map(aggregate(rows, { groupBy: xCol, value: y, agg }).map(item => [item.x, item.y]))
        entries.push({ name: y, data: categories.map(x => ({ x, y: map.has(x) ? map.get(x) : null })) })
      }
    }
    multi = entries
    series = []
    // 量纲差太远的多系列挤在同一条 Y 轴上，走势会被压平。这不是错误、也不改图，
    // 但要让模型知道「图看着平」是刻度问题，而不是数据没变化。
    const scales = entries.map(entry => {
      const vals = (entry.data || []).map(p => p.y).filter(v => typeof v === 'number' && v !== 0).map(Math.abs)
      return vals.length ? Math.max(...vals) : 0
    }).filter(v => v > 0)
    if (scales.length > 1) {
      const ratio = Math.max(...scales) / Math.min(...scales)
      if (ratio >= 20) {
        warnings.push('各系列数值量级相差 ' + Math.round(ratio) + ' 倍，共用一条 Y 轴时小量级系列会被压平；可加 log:true，或先用 derive zscore 标准化再比较走势')
      }
    }
    xLabel = prettyLabel(xCol)
    yLabel = yCol || yList[0] ? (prettyLabel(yCol || yList[0]) + ' ' + (AGG_ZH[agg] || agg)) : '数值'
    xNumeric = categories.length > 0 && categories.every(c => toNumber(c) !== null)
    computed = { categories: categories.length, series: entries.length, agg, sort: kind === 'bar' ? sortMode : multiSort, seriesBy: seriesByCol || null }
  } else if (kind === 'line') {
    const items = aggregate(rows, { groupBy: xCol, value: yCol, agg })
    const ordered = orderLineCategories(items, sortMode, spec.order, warnings, { sortExplicit })
    const valid = ordered.items.filter(i => i.y !== null)
    if (valid.length < ordered.items.length) warnings.push('有 ' + (ordered.items.length - valid.length) + ' 个分组没有可用数值，已略去')
    series = valid
    xNumeric = series.length > 0 && series.every(p => toNumber(p.x) !== null)
    xLabel = prettyLabel(xCol)
    yLabel = yCol ? (prettyLabel(yCol) + ' ' + (AGG_ZH[agg] || agg)) : '计数'
    yInteger = !yCol || agg === 'count'
    computed = { nGroups: series.length, totalGroups: valid.length, truncated: false, agg: yCol ? agg : 'count', sort: ordered.sort }
  } else {
    const groupBy = specGroup || xCol
    const items = sortItems(aggregate(rows, { groupBy, value: yCol, agg }), sortMode, spec.order)
    const valid = items.filter(i => i.y !== null)
    if (valid.length < items.length) warnings.push('有 ' + (items.length - valid.length) + ' 个分组没有可用数值，已略去')
    series = valid
    xLabel = prettyLabel(groupBy)
    yLabel = yCol ? (prettyLabel(yCol) + ' ' + (AGG_ZH[agg] || agg)) : '计数'
    yInteger = !yCol || agg === 'count'
    computed = { nGroups: series.length, totalGroups: valid.length, truncated: false, agg: yCol ? agg : 'count', sort: sortMode }
  }
  // 对数轴：非正值画不出来，先明确告知，别让模型以为图上空白是「没数据」。
  if (logAxis.x || logAxis.y) {
    const axisName = logAxis.y ? (logAxis.x ? 'X/Y 轴' : 'Y 轴') : 'X 轴'
    const bad = series.some(point => {
      const candidates = []
      if (logAxis.y) candidates.push(point.y)
      if (logAxis.x) candidates.push(point.x, point.x0, point.x1)
      return candidates.some(v => typeof v === 'number' && v <= 0)
    })
    if (bad) warnings.push(axisName + '存在非正值，对数轴无法显示这些点（可先做 derive 变换或过滤）')
  }
  return {
    id, type: kind, title, x: xCol, y: yCol,
    groupBy: specGroup || null, agg, sort: kind === 'bar' ? sortMode : undefined,
    log: logAxis, err: errKind,
    note: spec.note || '', xLabel, yLabel, warnings,
    series, groups, multi, computed, version: 1, createdAt: new Date().toISOString(),
  }
}

export function profileToPromptText(profile, fileMeta = {}) {
  const lines = []
  lines.push('文件：' + (fileMeta.fileName || '未命名') + '；类型：' + (fileMeta.kind || '') + '；行数：' + profile.rowCount + '；列数：' + profile.colCount)
  if (fileMeta.encoding) lines.push('文本编码：' + fileMeta.encoding + '；分隔符：' + (fileMeta.delimiter || ''))
  if (fileMeta.activeSheet) lines.push('工作表：' + fileMeta.activeSheet)
  lines.push('列概况（类型由宿主自动判定，若判定不合常理可在 columnTypes 里指定 numeric/categorical/date）：')
  for (const col of profile.columns) {
    const declared = col.declaredType ? '（已指定）' : ''
    if (col.type === 'numeric') {
      const s = col.stats || {}
      const excluded = col.excluded ? ' 非空但无法解析=' + col.excluded + (col.excludedExamples?.length ? '（如 ' + col.excludedExamples.join('、') + '）' : '') : ''
      lines.push('- ' + col.name + ' [数值' + declared + '] 非缺失=' + s.count + ' 缺失率=' + col.missingRate + ' 均值=' + s.mean + ' 标准差=' + s.std + ' 最小=' + s.min + ' 中位=' + s.median + ' 最大=' + s.max + excluded)
    } else if (col.type === 'date') {
      const d = col.dates || {}
      lines.push('- ' + col.name + ' [日期' + declared + '] 有效=' + d.count + ' 缺失率=' + col.missingRate + ' 范围=' + d.min + ' ~ ' + d.max + '（跨度 ' + d.spanDays + ' 天）')
    } else {
      const top = (col.counts?.top || []).map(t => t.value + '(' + t.count + ')').join(', ')
      lines.push('- ' + col.name + ' [类别' + declared + '] 唯一值=' + (col.counts?.unique ?? 0) + ' 缺失率=' + col.missingRate + ' 高频：' + top)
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
  // 输出被长度上限截断时，最后一个 } 之前的内容往往已经包含 plan / 部分 charts。
  // 救回这一部分，总比整轮结果丢掉、只剩宿主兜底更有价值。
  return repairTruncatedJson(trimmed)
}

/**
 * 截断 JSON 的抢救式解析：从尾部往前找「成员级」的截断点，补齐未闭合的括号再试。
 * 只做语法层面的收尾，不猜缺失内容——补出来的字段宁缺勿错。
 */
export function repairTruncatedJson(text) {
  const source = String(text || '')
  const start = source.indexOf('{')
  if (start < 0) return null
  const body = source.slice(start)
  if (body.length < 8) return null
  // 候选截断点：每个 , } ] 之后都可以试一次；从后往前试，尽量保留更多内容
  const cuts = []
  for (let i = body.length - 1; i > 1 && cuts.length < 400; i -= 1) {
    const ch = body[i]
    if (ch === ',' || ch === '}' || ch === ']') cuts.push(ch === ',' ? i : i + 1)
  }
  for (const cut of cuts) {
    const head = body.slice(0, cut)
    const closed = closeJsonBrackets(head)
    if (!closed) continue
    try {
      const parsed = JSON.parse(closed)
      if (parsed && typeof parsed === 'object') return parsed
    } catch { /* 换下一个截断点 */ }
  }
  return null
}

/** 补齐未闭合的 } 与 ]；字符串中间被截断或括号本身不配对时返回 null */
function closeJsonBrackets(text) {
  const stack = []
  let inString = false
  let escaped = false
  for (const ch of text) {
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') stack.push('}')
    else if (ch === '[') stack.push(']')
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null
    }
  }
  if (inString) return null
  return text + stack.reverse().join('')
}

// ---------------------------------------------------------------------------
// 查询通道：让模型能主动向宿主索取真实计算，而不是只靠一次性摘要。
// 每个 query 都由宿主在这里执行，结果原样回给模型，所以数字始终可追溯。
// ---------------------------------------------------------------------------

const WHERE_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'empty', 'notEmpty']
const MAX_QUERY_GROUPS = 30
const MAX_POSTHOC_PAIRS = 30
const QUERY_OPS = ['groupStats', 'corr', 'filter', 'test', 'rows', 'derive', 'missingPattern', 'regression', 'logistic', 'posthoc']

// 派生函数白名单：只有这些，且全部是逐行纯函数（rank/zscore 是整列统计后写回）。
// 不支持表达式求值，杜绝 eval 注入，也保证结果可复核。
const DERIVE_FUNCTIONS = ['log', 'ln', 'log10', 'sqrt', 'square', 'inverse', 'exp', 'abs', 'zscore', 'rank', 'percentRank', 'ratio', 'diff', 'bin', 'dummy']
const DERIVE_LABEL = {
  log: 'ln', ln: 'ln', log10: 'log10', sqrt: 'sqrt', square: 'sq', inverse: 'inv',
  exp: 'exp', abs: 'abs', zscore: 'z', rank: 'rank', percentRank: 'pctRank',
  ratio: 'ratio', diff: 'diff', bin: 'bin', dummy: 'is',
}

function applyDerive(fn, x, y, k) {
  switch (fn) {
    case 'log':
    case 'ln': return x > 0 ? Math.log(x) : null
    case 'log10': return x > 0 ? Math.log10(x) : null
    case 'sqrt': return x >= 0 ? Math.sqrt(x) : null
    case 'square': return x * x
    case 'inverse': return x !== 0 ? 1 / x : null
    case 'exp': return Math.exp(x)
    case 'abs': return Math.abs(x)
    case 'zscore': return x
    case 'ratio': return y === null || y === 0 ? null : x / y
    case 'diff': return y === null ? null : x - y
    case 'bin': return k ? Math.floor(x / k) * k : null
    default: return null
  }
}

function cellText(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

/**
 * where 支持三种写法：
 *   [clause, ...]                 → 全部满足（AND，兼容旧写法）
 *   {all:[…]} / {any:[…]} / {not:{…}} → 组合，可任意嵌套
 *   clause                        → 单个条件
 * 组合表达式的元素既可以是 clause，也可以是另一个组合。
 */
function matchWhere(row, where, columns) {
  if (where === null || where === undefined) return true
  if (Array.isArray(where)) {
    if (!where.length) return true
    return where.every(item => matchWhere(row, item, columns))
  }
  if (typeof where !== 'object') throw new Error('where 必须是条件数组或 {all}/{any}/{not} 对象')
  if (Array.isArray(where.any)) return where.any.some(item => matchWhere(row, item, columns))
  if (Array.isArray(where.all)) return where.all.every(item => matchWhere(row, item, columns))
  if (where.not !== undefined) return !matchWhere(row, where.not, columns)

  const column = cellText(where.column)
  if (!column) throw new Error('过滤条件缺少 column')
  if (!columns.includes(column)) throw new Error('过滤列「' + column + '」不在数据列中')
  const op = String(where.op || 'eq')
  if (!WHERE_OPS.includes(op)) throw new Error('不支持的过滤操作：' + op + '，可用：' + WHERE_OPS.join('/'))
  const raw = row?.[column]
  const text = cellText(raw)
  const num = toNumber(raw)
  const targetNum = toNumber(where.value)
  const targetText = cellText(where.value)
  if (op === 'empty') return text === ''
  if (op === 'notEmpty') return text !== ''
  if (op === 'contains') return text.includes(targetText)
  if (op === 'in') return Array.isArray(where.value) && where.value.map(cellText).includes(text)
  if (op === 'eq' || op === 'ne') {
    const same = (num !== null && targetNum !== null) ? num === targetNum : text === targetText
    return op === 'eq' ? same : !same
  }
  if (num === null || targetNum === null) return false
  if (op === 'gt') return num > targetNum
  if (op === 'gte') return num >= targetNum
  if (op === 'lt') return num < targetNum
  if (op === 'lte') return num <= targetNum
  return false
}

function rankOf(values) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0])
  const ranks = new Array(values.length)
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

/**
 * 清除本轮 derive 造出来的派生列。派生列只服务当前请求（画图、检验），
 * 不该写进档案，也不该残留在解析缓存的行对象上；请求收尾时统一删掉。
 */
export function cleanupDerived(rows, columns, baseColumnCount) {
  if (!Array.isArray(columns) || columns.length <= baseColumnCount) return
  const extra = columns.slice(baseColumnCount)
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    for (const name of extra) delete row[name]
  }
  columns.length = baseColumnCount
}

/**
 * 判定一列在模型里该按数值进入还是要展开成哑变量。
 * 数值判定沿用全局口径（非空值里 ≥50% 能转成数才算数值），否则按分类处理：
 * 水平按频次降序、并列按中文序，参照组取第一个水平。
 */
function classifyColumn(subset, name, role = '自变量') {
  const raw = subset.map(row => cellText(row?.[name]))
  const nonEmpty = raw.filter(v => v !== '')
  const numeric = nonEmpty.filter(v => toNumber(v) !== null)
  const isNumeric = nonEmpty.length > 0 && numeric.length >= Math.max(2, Math.ceil(nonEmpty.length * 0.5))
  if (isNumeric) return { name, kind: 'numeric' }
  const counts = new Map()
  for (const v of nonEmpty) counts.set(v, (counts.get(v) || 0) + 1)
  const levels = [...counts.entries()]
    .sort((a, b) => (b[1] - a[1]) || String(a[0]).localeCompare(String(b[0]), 'zh'))
    .map(([value]) => value)
  if (!levels.length) throw new Error(role + '「' + name + '」没有有效取值')
  if (levels.length === 1) throw new Error(role + '「' + name + '」只有一个取值「' + levels[0] + '」，无法进入模型（请先用 where 拆子集）')
  if (levels.length > 12) throw new Error('分类' + role + '「' + name + '」有 ' + levels.length + ' 个水平，哑变量后参数过多；请先用 where 收敛到关心的几类，或 derive 合并')
  return { name, kind: 'categorical', levels, reference: levels[0] }
}

/**
 * 为回归/Logistic 准备设计矩阵。
 * 数值列原样进入；分类列自动做「虚拟变量」编码（k 个水平 → k−1 列，参照组取样本量最大的那一类），
 * 并把用了哪一列做参照、生成了哪些列原样回报——不做「悄悄换了数据形状」这种事。
 * 返回的 predictors 已按行对齐（含缺失的行被丢掉并计数）。
 */
function buildRegressionDesign(subset, xNames, yName, op) {
  const specs = xNames.map(name => classifyColumn(subset, name))
  const yValues = []
  const predictorRows = []
  let dropped = 0
  let nonBinary = 0
  const yDistinct = new Map()
  for (const row of subset) {
    const y = toNumber(row?.[yName])
    if (y === null) {
      const text = cellText(row?.[yName])
      // 结局写成「存活/死亡」这类文本时，报「样本不足 n=0」等于没说；按非 0/1 结局计数，给出能落地的提示
      if (op === 'logistic' && text !== '') {
        yDistinct.set(text, (yDistinct.get(text) || 0) + 1)
        nonBinary += 1
        continue
      }
      dropped += 1
      continue
    }
    if (op === 'logistic') {
      const text = cellText(row?.[yName])
      yDistinct.set(text, (yDistinct.get(text) || 0) + 1)
      if (y !== 0 && y !== 1) { nonBinary += 1; continue }
    }
    const values = []
    let skip = false
    for (const spec of specs) {
      if (spec.kind === 'numeric') {
        const v = toNumber(row?.[spec.name])
        if (v === null) { skip = true; break }
        values.push({ name: spec.name, value: v })
      } else {
        const text = cellText(row?.[spec.name])
        if (text === '') { skip = true; break }
        // 参照组不出列，其余每个水平一列 0/1
        for (const level of spec.levels.slice(1)) {
          values.push({ name: spec.name + '=' + level, value: text === level ? 1 : 0 })
        }
      }
    }
    if (skip) { dropped += 1; continue }
    yValues.push(y)
    predictorRows.push(values)
  }
  if (op === 'logistic' && nonBinary > 0) {
    const sample = [...yDistinct.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([v, c]) => '「' + v + '」' + c + ' 行').join('、')
    throw new Error('Logistic 的因变量必须是 0/1（当前有 ' + nonBinary + ' 行不是，取值如 ' + sample
      + '）；可先用 where 限定子集，或用 derive fn=dummy 造一列 0/1')
  }
  const termNames = []
  for (const spec of specs) {
    if (spec.kind === 'numeric') termNames.push(spec.name)
    else for (const level of spec.levels.slice(1)) termNames.push(spec.name + '=' + level)
  }
  const predictors = termNames.map((name, idx) => ({ name, values: predictorRows.map(rowValues => rowValues[idx].value) }))
  const dummyCoded = specs.filter(s => s.kind === 'categorical').map(s => ({
    column: s.name,
    reference: s.reference,
    levels: s.levels,
    created: s.levels.slice(1).map(level => s.name + '=' + level),
  }))
  return { y: yValues, predictors, termNames, dummyCoded, dropped }
}

/**
 * 执行一条模型发来的查询。失败时抛错，由调用方转成 { error } 回给模型，
 * 这样模型能看到「列名不存在」之类的真实原因并自我修正。
 */
/**
 * 自定义脚本里的数字分两类：脚本自己算的描述量（照原样展示，标注来源是脚本），
 * 以及模型点名请求复核的关键量（expect）。复核一律用宿主自己的算法重算一遍，
 * 对不上就如实标出来——这是「脚本可以自由，但数字不能随便」的落地方式。
 */
const CUSTOM_CHECK_RTOL = 1e-3

function describeExpectation(item) {
  if (item.kind === 'n') return '行数'
  if (item.kind === 'corr') return '相关系数 ' + item.x + ' × ' + item.y
  if (item.kind === 'slope') return '斜率 ' + item.y + ' ~ ' + item.x
  const names = { mean: '均值', sd: '标准差', median: '中位数', min: '最小值', max: '最大值' }
  return (names[item.kind] || item.kind) + ' ' + item.column
}

function verifyExpectations(items, { where, columns, rows }) {
  const checks = []
  for (const item of Array.isArray(items) ? items : []) {
    const base = { label: describeExpectation(item), kind: item.kind, expected: item.value, got: null, ok: false }
    try {
      let got = null
      if (item.kind === 'n') {
        got = runQuery({ op: 'filter', where }, columns, rows).rows
      } else if (item.kind === 'corr') {
        got = runQuery({ op: 'corr', where, x: item.x, y: item.y, method: item.method || 'pearson' }, columns, rows).r
      } else if (item.kind === 'slope') {
        const res = runQuery({ op: 'regression', where, y: item.y, x: [item.x] }, columns, rows)
        const term = (res.terms || []).find(t => t.name === item.x)
        got = term ? term.coef : null
      } else {
        const key = { mean: 'mean', sd: 'std', median: 'median', min: 'min', max: 'max' }[item.kind]
        if (!key) { checks.push({ ...base, note: '不支持的复核类型' }); continue }
        const entry = (runQuery({ op: 'filter', where }, columns, rows).columns || []).find(c => c.name === item.column)
        got = entry && entry.stats ? entry.stats[key] : null
      }
      const numeric = Number(got)
      if (!Number.isFinite(numeric)) {
        checks.push({ ...base, note: '宿主算不出这个量（可能整列缺失或类型不符）' })
        continue
      }
      const diff = numeric - item.value
      const tol = item.kind === 'n' ? 0 : Math.max(Math.abs(item.value) * CUSTOM_CHECK_RTOL, 1e-6)
      checks.push({ ...base, got: round(numeric, 6), diff: round(diff, 6), ok: Math.abs(diff) <= tol + 1e-12 })
    } catch (error) {
      checks.push({ ...base, note: '复核失败：' + (error instanceof Error ? error.message : String(error)) })
    }
  }
  return checks
}

export function runQuery(query, columns, rows) {
  if (!query || typeof query !== 'object') throw new Error('查询必须是对象')
  const op = cellText(query.op)
  const columnSet = new Set(columns)
  const need = (name, role) => {
    const value = cellText(name)
    if (!value) throw new Error(role + '不能为空')
    if (!columnSet.has(value)) throw new Error(role + '「' + value + '」不在数据列中')
    return value
  }
  // where 既可以是条件数组，也可以是 {all}/{any}/{not} 组合对象，两种都要认。
  const hasWhere = Array.isArray(query.where)
    ? query.where.length > 0
    : Boolean(query.where) && typeof query.where === 'object'
  const subset = hasWhere ? rows.filter(row => matchWhere(row, query.where, columns)) : rows

  // 自定义脚本：宿主把（已按条件过滤的）数据交给沙箱，脚本自己算，宿主只负责
  // 限量、复核与留痕。数字仍然来自真实数据，只是「怎么算」由模型决定。
  if (op === 'custom') {
    const requested = Number(query.timeoutMs)
    const timeoutMs = Number.isFinite(requested) && requested > 0
      ? Math.min(Math.max(requested, 500), CUSTOM_TIMEOUT_MS)
      : CUSTOM_TIMEOUT_MS
    const run = runCustomScript({ code: query.code, rows: subset, columns, timeoutMs })
    if (!run.ok) throw new Error(run.error)
    const checks = verifyExpectations(run.value.expect, { where: query.where, columns, rows })
    return {
      op,
      purpose: cellText(query.purpose),
      custom: true,
      ms: run.ms,
      logs: run.logs,
      rowsUsed: subset.length,
      ofRows: rows.length,
      where: query.where || null,
      scalars: run.value.scalars,
      tables: run.value.tables,
      series: run.value.series,
      notes: run.value.notes,
      checks,
      warnings: run.value.warnings,
      code: String(query.code || ''),
    }
  }

  // 看几行原始数据：让模型能发现「30 当缺失」「单位不一致」「日期写成 2026.3.1」这类
  // 只有看到原值才暴露的问题。采样是确定性的（首、尾、等距中段），不是随机。
  if (op === 'rows') {
    const requested = Number(query.limit)
    const limit = Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), 50) : 10
    const wanted = Array.isArray(query.columns) && query.columns.length
      ? query.columns.map((c, i) => need(c, '列 ' + (i + 1)))
      : columns.slice(0, 12)
    const indexes = []
    if (subset.length <= limit) {
      for (let i = 0; i < subset.length; i += 1) indexes.push(i)
    } else {
      const step = (subset.length - 1) / (limit - 1)
      for (let i = 0; i < limit; i += 1) indexes.push(Math.round(i * step))
    }
    const samples = indexes.map((idx) => {
      const row = subset[idx]
      const out = {}
      for (const col of wanted) out[col] = row?.[col] ?? ''
      return out
    })
    return {
      op, columns: wanted, rows: samples, ofRows: subset.length,
      totalRows: rows.length, where: query.where || null,
      sampled: subset.length > samples.length,
      note: '采样为确定性的等距抽样，用于判断数据形态与异常值，不能当作完整数据读数。',
    }
  }

  // 缺失模式：单列缺失率之外，还要看「哪几列一起缺」——这通常意味着同一批样本没测。
  if (op === 'missingPattern') {
    const cols = Array.isArray(query.columns) && query.columns.length
      ? query.columns.map((c, i) => need(c, '列 ' + (i + 1)))
      : columns
    const missingCounts = new Map(cols.map(c => [c, 0]))
    const pairs = new Map()
    const missingCols = []
    let complete = 0
    let anyMissing = 0
    const distribution = { 0: 0, 1: 0, 2: 0, '3+': 0 }
    for (const row of subset) {
      const missingHere = []
      for (const col of cols) {
        if (cellText(row?.[col]) === '') missingHere.push(col)
      }
      for (const col of missingHere) missingCounts.set(col, missingCounts.get(col) + 1)
      if (!missingHere.length) complete += 1
      else {
        anyMissing += 1
        if (missingHere.length === 1) distribution[1] += 1
        else if (missingHere.length === 2) distribution[2] += 1
        else distribution['3+'] += 1
        for (let i = 0; i < missingHere.length; i += 1) {
          for (let j = i + 1; j < missingHere.length; j += 1) {
            const key = missingHere[i] + '␟' + missingHere[j]
            pairs.set(key, (pairs.get(key) || 0) + 1)
          }
        }
      }
    }
    distribution[0] = complete
    for (const col of cols) if (missingCounts.get(col) > 0) missingCols.push(col)
    const topPairs = [...pairs.entries()]
      .map(([key, count]) => {
        const [a, b] = key.split('␟')
        return { a, b, together: count, pctOfRows: subset.length ? round(count / subset.length, 4) : 0 }
      })
      .sort((x, y) => y.together - x.together)
      .slice(0, 5)
    return {
      op, rows: subset.length, ofRows: rows.length, where: query.where || null,
      columns: cols.map(col => ({
        name: col, missing: missingCounts.get(col),
        missingRate: subset.length ? round(missingCounts.get(col) / subset.length, 4) : 0,
      })),
      missingColumns: missingCols,
      completeRows: complete,
      rowsWithMissing: anyMissing,
      distribution,
      coMissingPairs: topPairs,
    }
  }

  // 派生列：只用白名单函数，绝不 eval。算出的列临时挂到工作集上，
  // 同一轮的后续查询与图表都能直接引用它。
  if (op === 'derive') {
    const fn = cellText(query.fn).toLowerCase()
    if (!DERIVE_FUNCTIONS.includes(fn)) {
      throw new Error('不支持的派生函数：' + (fn || '（空）') + '，可用：' + DERIVE_FUNCTIONS.join('/'))
    }
    const source = need(query.col || query.x, '源列')
    const second = cellText(query.y) ? need(query.y, '第二列') : null
    const name = cellText(query.name) || (DERIVE_LABEL[fn] + '(' + source + ')')
    if (columns.includes(name)) throw new Error('派生列名「' + name + '」与已有列重名，请换一个 name')
    if ((fn === 'ratio' || fn === 'diff') && !second) throw new Error(fn + ' 需要同时给出 col 与 y 两列')
    const k = Number(query.k)
    const kValue = Number.isFinite(k) && k !== 0 ? k : null
    if (fn === 'bin' && !kValue) throw new Error('bin 需要给出 k（箱宽），例如 {"op":"derive","fn":"bin","col":"产量_g","k":5}')

    const values = new Array(rows.length).fill(null)
    let skipped = 0
    let computed = 0
    const sourceValues = rows.map(row => toNumber(row?.[source]))
    const secondValues = second ? rows.map(row => toNumber(row?.[second])) : null

    // dummy 走文本匹配：把某个水平编成 1，其余（含参照）编成 0，供 regression / logistic 直接使用。
    if (fn === 'dummy') {
      const level = cellText(query.value)
      if (!level) throw new Error('dummy 需要给出 value（要编成 1 的那个取值），例如 {"op":"derive","fn":"dummy","col":"组别","value":"处理"}')
      const distinct = new Set(rows.map(row => cellText(row?.[source])).filter(v => v !== ''))
      if (!distinct.has(level)) {
        throw new Error('「' + source + '」里没有取值「' + level + '」，现有取值：' + [...distinct].slice(0, 8).join('、'))
      }
      for (let i = 0; i < rows.length; i += 1) {
        const text = cellText(rows[i]?.[source])
        if (text === '') { skipped += 1; continue }
        values[i] = text === level ? 1 : 0
        computed += 1
      }
    } else if (fn === 'rank' || fn === 'percentRank') {
      const pairsList = []
      for (let i = 0; i < sourceValues.length; i += 1) {
        if (sourceValues[i] !== null) pairsList.push([sourceValues[i], i])
      }
      const ranks = rankOf(pairsList.map(p => p[0]))
      const denominator = pairsList.length > 1 ? pairsList.length - 1 : 1
      pairsList.forEach(([, idx], position) => {
        values[idx] = fn === 'rank' ? ranks[position] : round((ranks[position] - 1) / denominator, 6)
        computed += 1
      })
    } else {
      for (let i = 0; i < rows.length; i += 1) {
        const x = sourceValues[i]
        if (x === null) { skipped += 1; continue }
        const y = secondValues ? secondValues[i] : null
        if (secondValues && y === null) { skipped += 1; continue }
        const result = applyDerive(fn, x, y, kValue)
        if (result === null) { skipped += 1; continue }
        values[i] = round(result, 8)
        computed += 1
      }
    }
    // zscore 需要整列均值与标准差，单独算一遍再覆盖
    if (fn === 'zscore') {
      const finite = values.filter(v => v !== null)
      const mean = finite.reduce((a, b) => a + b, 0) / (finite.length || 1)
      const variance = finite.length > 1 ? finite.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (finite.length - 1) : 0
      const sd = Math.sqrt(variance)
      if (sd > 0) {
        for (let i = 0; i < values.length; i += 1) if (values[i] !== null) values[i] = round((values[i] - mean) / sd, 6)
      } else {
        for (let i = 0; i < values.length; i += 1) values[i] = values[i] === null ? null : 0
      }
    }

    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i]) rows[i][name] = values[i] === null ? '' : values[i]
    }
    columns.push(name)
    const numericValues = values.filter(v => v !== null)
    const result = {
      op, fn, name, source, second, derived: name,
      n: numericValues.length, skipped, ofRows: rows.length,
      stats: numericStats(numericValues),
      note: '该列只在本轮有效：可直接用于后续 groupStats/corr/test 或图表，不会写入档案。',
    }
    if (secondValues && numericValues.length > 2) {
      const paired = []
      for (let i = 0; i < values.length; i += 1) {
        if (values[i] !== null && secondValues[i] !== null) paired.push([values[i], secondValues[i]])
      }
      result.corrWithSecond = {
        column: second,
        r: pearson(paired.map(p => p[0]), paired.map(p => p[1])),
        n: paired.length,
      }
    }
    return result
  }

  if (op === 'groupStats') {
    const by = need(query.by, '分组列')
    const value = cellText(query.value) ? need(query.value, '统计列') : null
    const buckets = new Map()
    for (const row of subset) {
      const key = cellText(row?.[by]) || '（缺失）'
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(row)
    }
    const groups = []
    for (const [key, list] of buckets.entries()) {
      const entry = { key, n: list.length }
      if (value) entry.stats = numericStats(list.map(r => toNumber(r?.[value])).filter(v => v !== null))
      groups.push(entry)
    }
    groups.sort((a, b) => b.n - a.n)
    return {
      op, by, value, where: query.where || null, rows: subset.length,
      totalGroups: groups.length, groups: groups.slice(0, MAX_QUERY_GROUPS),
      truncated: groups.length > MAX_QUERY_GROUPS,
    }
  }

  if (op === 'corr') {
    const x = need(query.x, 'X 列')
    const y = need(query.y, 'Y 列')
    const method = query.method === 'spearman' ? 'spearman' : 'pearson'
    const controlRaw = Array.isArray(query.controls) ? query.controls : (query.controls ? [query.controls] : [])
    const controlNames = controlRaw.map((v, i) => need(v, '控制变量 ' + (i + 1)))
    if (controlNames.includes(x) || controlNames.includes(y)) throw new Error('控制变量不能与 x / y 相同')
    if (controlNames.length > 5) throw new Error('控制变量最多 5 个（当前 ' + controlNames.length + ' 个）')
    // 控制变量常是分组列（批次、处理组），要求它先变成数字等于把最常见的用法挡在门外：
    // 分类控制变量自动展开成 k−1 个 0/1 项，参照组规则与回归一致。
    const controlSpecs = controlNames.map(name => classifyColumn(subset, name, '控制变量'))
    const controlTerms = []
    for (const spec of controlSpecs) {
      if (spec.kind === 'numeric') controlTerms.push({ name: spec.name, values: [] })
      else for (const level of spec.levels.slice(1)) controlTerms.push({ name: spec.name + '=' + level, values: [] })
    }
    if (controlTerms.length > 8) {
      throw new Error('控制项展开后达到 ' + controlTerms.length + ' 个（分类列会变成哑变量），请减少控制变量或先 derive 合并水平')
    }
    const xs = [], ys = []
    for (const row of subset) {
      const a = toNumber(row?.[x]), b = toNumber(row?.[y])
      if (a === null || b === null) continue
      const pending = []
      let skip = false
      for (const spec of controlSpecs) {
        if (spec.kind === 'numeric') {
          const v = toNumber(row?.[spec.name])
          if (v === null) { skip = true; break }
          pending.push(v)
        } else {
          const text = cellText(row?.[spec.name])
          if (text === '') { skip = true; break }
          // 参照组不出列，其余每个水平一列 0/1
          for (const level of spec.levels.slice(1)) pending.push(text === level ? 1 : 0)
        }
      }
      if (skip) continue
      xs.push(a)
      ys.push(b)
      pending.forEach((v, i) => controlTerms[i].values.push(v))
    }
    if (xs.length < 3) throw new Error('配对样本不足（n=' + xs.length + '），无法计算相关')
    const r = method === 'spearman' ? pearson(rankOf(xs), rankOf(ys)) : pearson(xs, ys)
    const n = xs.length
    // 相关的显著性用 t 近似：t = r·sqrt((n−2)/(1−r²))，df = n−2；r 恰好 ±1 时 p 记 0。
    const df = n - 2
    let t = null
    let p = null
    if (r !== null && Math.abs(r) < 1) {
      t = r * Math.sqrt(df / (1 - r * r))
      p = stats.tTwoSidedP(t, df)
    } else if (r !== null) {
      p = 0
    }
    // 置信区间走 Fisher z 变换；n ≤ 3 时不必给
    let ci = null
    if (r !== null && Math.abs(r) < 1 && n > 3) {
      const z = 0.5 * Math.log((1 + r) / (1 - r))
      const se = 1 / Math.sqrt(n - 3)
      const zc = 1.959963984540054
      ci = { low: round(Math.tanh(z - zc * se), 4), high: round(Math.tanh(z + zc * se), 4) }
    }
    const strength = r === null ? '' : Math.abs(r) >= 0.7 ? '强' : Math.abs(r) >= 0.4 ? '中等' : Math.abs(r) >= 0.2 ? '弱' : '极弱'
    // 给了 controls 就再算一遍偏相关：先各自回归掉控制变量，再对残差求相关。
    let partial = null
    if (controlNames.length) {
      const pr = stats.partialCorrelation(xs, ys, controlTerms)
      partial = {
        ...pr,
        controls: controlNames,
        controlTerms: controlTerms.map(t => t.name),
        dummyCoded: controlSpecs.filter(s => s.kind === 'categorical').map(s => ({
          column: s.name, reference: s.reference, levels: s.levels,
          created: s.levels.slice(1).map(level => s.name + '=' + level),
        })),
        strength: Math.abs(pr.r) >= 0.7 ? '强' : Math.abs(pr.r) >= 0.4 ? '中等' : Math.abs(pr.r) >= 0.2 ? '弱' : '极弱',
      }
    }
    return {
      op, x, y, method, n, r,
      t: t === null ? null : round(t, 4),
      df,
      p: p === null ? null : stats.roundP(p),
      ci95: ci,
      controls: controlNames.length ? controlNames : null,
      partial,
      note: n < 30 ? 'n=' + n + '，样本偏少，p 与 r 都不稳定' : null,
      strength: r === null ? null : (r > 0 ? '正相关（' + strength + '）' : r < 0 ? '负相关（' + strength + '）' : '无线性相关'),
      where: query.where || null,
    }
  }

  if (op === 'filter') {
    const summary = []
    for (const col of columns) {
      const values = subset.map(r => r?.[col])
      const type = inferColumnType(values)
      const missing = values.filter(v => cellText(v) === '').length
      const entry = {
        name: col, type, missing,
        missingRate: subset.length ? round(missing / subset.length, 4) : 0,
      }
      if (type === 'numeric') entry.stats = numericStats(values.map(toNumber).filter(v => v !== null))
      else entry.counts = valueCounts(values, 5)
      summary.push(entry)
    }
    return { op, where: query.where || null, rows: subset.length, ofRows: rows.length, columns: summary }
  }

  if (op === 'test') {
    const kind = cellText(query.kind)
    if (!stats.TEST_KINDS.includes(kind)) {
      throw new Error('不支持的检验类型：' + (kind || '（空）') + '，可用：' + stats.TEST_KINDS.join('/'))
    }
    const alphaNum = Number(query.alpha)
    const alpha = Number.isFinite(alphaNum) && alphaNum > 0 && alphaNum < 1 ? alphaNum : 0.05
    const base = { op, kind, alpha, rows: subset.length, where: query.where || null }
    const numericColumn = (name, role) => {
      const col = need(name, role)
      return subset.map(r => toNumber(r?.[col])).filter(v => v !== null)
    }
    const pairedColumns = (roleA, roleB) => {
      const x = need(query.x, roleA)
      const y = need(query.y, roleB)
      const av = []
      const bv = []
      for (const row of subset) {
        const a = toNumber(row?.[x])
        const b = toNumber(row?.[y])
        if (a !== null && b !== null) { av.push(a); bv.push(b) }
      }
      return { x, y, av, bv }
    }
    const collectGroups = () => {
      const by = need(query.by, '分组列')
      const value = need(query.value, '统计列')
      const buckets = new Map()
      for (const row of subset) {
        const v = toNumber(row?.[value])
        if (v === null) continue
        const key = cellText(row?.[by]) || '（缺失）'
        if (!buckets.has(key)) buckets.set(key, [])
        buckets.get(key).push(v)
      }
      const groups = [...buckets.entries()].map(([name, values]) => ({ name, values }))
      if (groups.length < 2) throw new Error('按「' + by + '」分组后只有 ' + groups.length + ' 组有数值，无法检验')
      return groups
    }

    if (kind === 't_test') {
      if (query.paired === true) {
        const { x, y, av, bv } = pairedColumns('X 列', 'Y 列')
        return { ...base, paired: true, x, y, ...stats.pairedTTest(av, bv, { alpha }) }
      }
      const groups = collectGroups()
      if (groups.length !== 2) {
        throw new Error('独立样本 t 检验需要恰好 2 组，当前 ' + groups.length + ' 组（' + groups.map(g => g.name).join('、') + '）；多组请用 anova')
      }
      return {
        ...base,
        paired: false,
        by: cellText(query.by),
        value: cellText(query.value),
        groupNames: groups.map(g => g.name),
        ...stats.tTest(groups[0].values, groups[1].values, { equalVar: query.equalVar === true, alpha }),
      }
    }
    if (kind === 'mann_whitney') {
      const groups = collectGroups()
      if (groups.length !== 2) throw new Error('Mann-Whitney 检验需要恰好 2 组，当前 ' + groups.length + ' 组')
      return {
        ...base,
        by: cellText(query.by),
        value: cellText(query.value),
        groupNames: groups.map(g => g.name),
        ...stats.mannWhitney(groups[0].values, groups[1].values),
      }
    }
    if (kind === 'wilcoxon') {
      const { x, y, av, bv } = pairedColumns('X 列', 'Y 列')
      return { ...base, x, y, ...stats.wilcoxon(av, bv) }
    }
    if (kind === 'anova' || kind === 'kruskal_wallis' || kind === 'levene') {
      const groups = collectGroups()
      const payload = kind === 'anova'
        ? stats.anova(groups, { alpha })
        : kind === 'kruskal_wallis' ? stats.kruskalWallis(groups) : stats.levene(groups)
      return { ...base, by: cellText(query.by), value: cellText(query.value), ...payload }
    }
    if (kind === 'normality') {
      const values = numericColumn(query.value, '待检验列')
      return { ...base, value: cellText(query.value), ...stats.normality(values) }
    }
    if (kind === 'chi_square') {
      const x = need(query.x, 'X 列')
      const y = need(query.y, 'Y 列')
      const rowKeys = []
      const colKeys = []
      const counts = new Map()
      for (const row of subset) {
        const a = cellText(row?.[x]) || '（缺失）'
        const b = cellText(row?.[y]) || '（缺失）'
        if (!rowKeys.includes(a)) rowKeys.push(a)
        if (!colKeys.includes(b)) colKeys.push(b)
        const key = a + '\u0000' + b
        counts.set(key, (counts.get(key) || 0) + 1)
      }
      if (rowKeys.length > 30 || colKeys.length > 30) {
        throw new Error('列联表过大（' + rowKeys.length + '×' + colKeys.length + '），请先用 where 过滤')
      }
      const table = rowKeys.map(a => colKeys.map(b => counts.get(a + '\u0000' + b) || 0))
      return { ...base, x, y, ...stats.chiSquare(table, rowKeys, colKeys) }
    }
    throw new Error('不支持的检验类型：' + kind)
  }

  if (op === 'regression' || op === 'logistic') {
    const yName = need(query.y, '因变量列')
    const xRaw = Array.isArray(query.x) ? query.x : (query.x !== undefined && query.x !== null ? [query.x] : (Array.isArray(query.xs) ? query.xs : []))
    const xNames = xRaw.map((v, i) => need(v, '自变量列 ' + (i + 1)))
    if (!xNames.length) throw new Error(op + ' 需要给出 x（自变量列，可传数组）与 y（因变量列）')
    if (xNames.length > 12) throw new Error('自变量最多 12 个（当前 ' + xNames.length + ' 个）')
    const alphaNum = Number(query.alpha)
    const alpha = Number.isFinite(alphaNum) && alphaNum > 0 && alphaNum < 1 ? alphaNum : 0.05
    const robust = query.robust === 'hc1' ? 'hc1' : query.robust === 'hc3' ? 'hc3' : null
    const built = buildRegressionDesign(subset, xNames, yName, op)
    const needed = built.predictors.length + 2
    if (built.y.length < needed) {
      throw new Error('有效样本不足（n=' + built.y.length + '，参数 ' + built.predictors.length + ' 个），无法拟合')
    }
    const fit = op === 'logistic'
      ? stats.logistic(built.y, built.predictors, { alpha, intercept: query.intercept !== false })
      : stats.ols(built.y, built.predictors, { alpha, intercept: query.intercept !== false, robust })
    return {
      op,
      y: yName,
      x: xNames,
      terms: built.termNames,
      dummyCoded: built.dummyCoded.length ? built.dummyCoded : null,
      where: query.where || null,
      rows: subset.length,
      dropped: built.dropped,
      ...fit,
    }
  }

  if (op === 'posthoc') {
    const by = need(query.by, '分组列')
    const value = need(query.value, '统计列')
    const kindRaw = cellText(query.kind) || 'tukey'
    const alias = { tukey_hsd: 'tukey', tukey: 'tukey', bonferroni: 'bonferroni', t: 'bonferroni', t_test: 'bonferroni', dunn: 'dunn' }
    const kind = alias[kindRaw.toLowerCase()]
    if (!kind) throw new Error('不支持的事后比较：' + kindRaw + '，可用：tukey / bonferroni / dunn')
    const alphaNum = Number(query.alpha)
    const alpha = Number.isFinite(alphaNum) && alphaNum > 0 && alphaNum < 1 ? alphaNum : 0.05
    const buckets = new Map()
    for (const row of subset) {
      const v = toNumber(row?.[value])
      if (v === null) continue
      const key = cellText(row?.[by]) || '（缺失）'
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(v)
    }
    const groups = [...buckets.entries()].map(([name, values]) => ({ name, values }))
      .filter(g => g.values.length >= 2)
      .sort((a, b) => b.values.length - a.values.length)
    if (groups.length < 2) throw new Error('按「' + by + '」分组后不足 2 组有 2 个以上数值，无法做多重比较')
    if (groups.length > 10) throw new Error('分组过多（' + groups.length + ' 组），两两比较会产生 ' + (groups.length * (groups.length - 1) / 2) + ' 对；请先用 where 收敛到关心的几组')
    const result = kind === 'tukey' ? stats.tukeyHSD(groups, { alpha })
      : kind === 'bonferroni' ? stats.pairwiseT(groups, { alpha, adjust: query.adjust === 'none' ? 'none' : 'bonferroni' })
        : stats.dunn(groups, { alpha, adjust: query.adjust === 'bh' ? 'bh' : 'bonferroni' })
    const pairs = (result.pairs || []).slice(0, MAX_POSTHOC_PAIRS)
    return {
      ...result,
      op, kind, by, value, where: query.where || null,
      rows: subset.length,
      groupsIncluded: groups.map(g => ({ name: g.name, n: g.values.length })),
      pairs,
      truncated: (result.pairs || []).length > pairs.length,
      significantPairs: (result.pairs || []).filter(p => p.significant).length,
      note: kind === 'dunn'
        ? 'Dunn 用于 Kruskal-Wallis 之后；显著性按 ' + (result.adjust === 'bh' ? 'BH' : 'Bonferroni') + ' 校正'
        : 'Tukey/Bonferroni 用于 ANOVA 之后；先跑 anova 确认总体差异，再看逐对结果',
    }
  }

  throw new Error('不支持的查询类型：' + (op || '（空）') + '，可用：' + QUERY_OPS.join('/'))
}

/**
 * 把一条已执行的查询压成一行人话，用于步骤卡里的「本轮计算」与归档。
 * 数字都来自宿主刚算出的结果，不做任何改写。
 */
export function describeQueryEntry(entry) {
  const q = (entry && entry.query) || {}
  const r = (entry && entry.result) || null
  const opName = q.op === 'groupStats' ? '分组统计'
    : q.op === 'custom' ? '自定义计算'
    : q.op === 'corr' ? '相关分析'
      : q.op === 'filter' ? '子集概况'
        : q.op === 'test' ? ('统计检验 ' + String(q.kind || ''))
          : q.op === 'rows' ? '原始行采样'
            : q.op === 'derive' ? ('派生列 ' + String(q.fn || ''))
              : q.op === 'missingPattern' ? '缺失模式'
              : q.op === 'regression' ? '回归'
                : q.op === 'logistic' ? 'Logistic 回归'
                  : q.op === 'posthoc' ? ('事后比较 ' + String(q.kind || 'tukey'))
                    : String(q.op || '计算')
  if (entry && entry.error) return opName + '失败：' + entry.error
  if (!r) return opName
  const where = q.where ? '（已过滤子集）' : ''
  if (q.op === 'custom') {
    // 摘要只给规模和复核结论：标量、表格、附注都在脚本卡片里，重复一遍反而看不清重点。
    const tables = (r.tables || []).length ? '，' + r.tables.length + ' 张表' : ''
    const series = (r.series || []).length ? '，' + r.series.length + ' 条序列' : ''
    const checks = (r.checks || []).length
      ? '，交叉复核 ' + r.checks.filter(c => c.ok).length + '/' + r.checks.length + ' 一致'
      : '，未声明复核项'
    const failed = (r.checks || []).filter(c => !c.ok && !c.note).map(c => c.label).slice(0, 3)
    return '自定义计算' + (r.purpose ? '：' + r.purpose : '')
      + '（' + r.rowsUsed + '/' + r.ofRows + ' 行' + where + '，' + (r.ms || 0) + ' ms）'
      + tables + series
      + checks
      + (failed.length ? ' · 与标准算法不一致：' + failed.join('、') : '')
  }
  if (q.op === 'groupStats') {
    const groups = (r.groups || []).map(g => g.key + ' n=' + g.n + (g.stats && g.stats.mean !== null ? ' 均值=' + g.stats.mean : '')).join('；')
    return '分组统计：按 ' + (r.by || q.by) + ' 分组' + (q.value ? '，统计 ' + q.value : '') + where
      + ' · ' + (r.totalGroups || 0) + ' 组：' + groups.slice(0, 400) + (r.truncated ? '（已截断）' : '')
  }
  if (q.op === 'corr') {
    const p = r.p !== null && r.p !== undefined ? '，p=' + r.p : ''
    const ci = r.ci95 ? '，95%CI[' + r.ci95.low + ', ' + r.ci95.high + ']' : ''
    const partialDummy = r.partial && r.partial.dummyCoded && r.partial.dummyCoded.length
      ? '（' + r.partial.dummyCoded.map(d => d.column + ' 按哑变量处理，参照=' + d.reference).join('；') + '）'
      : ''
    const partial = r.partial ? '；控制 ' + (r.controls || []).join('、') + ' 后 r=' + r.partial.r + '（p=' + r.partial.p + '，n=' + r.partial.n + '，df=' + r.partial.df + '）' + partialDummy : ''
    return '相关分析：' + r.x + ' × ' + r.y + '（' + (r.method === 'spearman' ? 'Spearman' : 'Pearson') + '）r=' + r.r + p + '，n=' + r.n + ci + partial + where
  }
  if (q.op === 'filter') return '子集概况' + where + '：' + r.rows + '/' + r.ofRows + ' 行'
  if (q.op === 'rows') {
    return '原始行采样' + where + '：' + (r.rows ? r.rows.length : 0) + ' 行（共 ' + r.ofRows + ' 行）'
      + (r.sampled ? '，等距抽样' : '')
  }
  if (q.op === 'derive') {
    const s = r.stats || {}
    return '派生列 ' + r.fn + '：' + r.name + ' · n=' + r.n
      + (s.mean !== undefined ? '，均值=' + s.mean + '，标准差=' + s.std + '，范围 ' + s.min + '~' + s.max : '')
      + (r.skipped ? '，跳过 ' + r.skipped + ' 行' : '')
      + (r.corrWithSecond && r.corrWithSecond.r !== null ? '，与 ' + r.corrWithSecond.column + ' r=' + r.corrWithSecond.r : '')
  }
  if (q.op === 'missingPattern') {
    const worst = (r.columns || []).filter(c => c.missing > 0).sort((a, b) => b.missing - a.missing).slice(0, 3)
      .map(c => c.name + ' 缺 ' + c.missing).join('；')
    return '缺失模式：完整行 ' + r.completeRows + '/' + r.rows + '，有缺失的列 ' + (r.missingColumns || []).length + ' 个'
      + (worst ? '（' + worst + '）' : '')
      + (r.coMissingPairs && r.coMissingPairs.length ? '，最常同缺：' + r.coMissingPairs[0].a + '+' + r.coMissingPairs[0].b + ' ' + r.coMissingPairs[0].together + ' 行' : '')
  }
  if (q.op === 'regression') {
    const coefs = (r.terms || []).filter(t => t.name !== '（截距）')
      .map(t => t.name + '=' + t.coef + (t.p !== null ? '（p=' + t.p + '）' : '')).join('，')
    return '回归：' + r.y + ' ~ ' + (r.x || []).join(' + ') + ' · n=' + r.n
      + (r.dropped ? '（略去 ' + r.dropped + ' 行缺失）' : '')
      + (r.seType && r.seType !== 'classic' ? '，' + r.seType + ' 稳健标准误' : '')
      + (r.dummyCoded && r.dummyCoded.length ? '，哑变量：' + r.dummyCoded.map(d => d.column + '（参照=' + d.reference + '）').join('、') : '')
      + '，R²=' + r.r2 + (r.adjR2 !== null ? '，调整 R²=' + r.adjR2 : '')
      + (r.F !== null ? '，F=' + r.F + '（p=' + r.fP + '）' : '')
      + ' · ' + coefs
      + (r.notes && r.notes.length ? ' · 注意：' + r.notes.join('；') : '')
  }
  if (q.op === 'logistic') {
    const coefs = (r.terms || []).filter(t => t.name !== '（截距）')
      .map(t => t.name + ' OR=' + t.oddsRatio + (t.p !== null ? '（p=' + t.p + '）' : '')).join('，')
    return 'Logistic 回归：' + r.y + ' ~ ' + (r.x || []).join(' + ') + ' · n=' + r.n
      + (r.dropped ? '（略去 ' + r.dropped + ' 行）' : '')
      + (r.dummyCoded && r.dummyCoded.length ? '，哑变量：' + r.dummyCoded.map(d => d.column + '（参照=' + d.reference + '）').join('、') : '')
      + '，McFadden R²=' + r.mcfaddenR2 + '，AUC=' + (r.auc === null ? '—' : r.auc)
      + '，准确率=' + r.accuracy
      + ' · ' + coefs
      + (r.notes && r.notes.length ? ' · 注意：' + r.notes.join('；') : '')
  }
  if (q.op === 'posthoc') {
    const sig = (r.pairs || []).filter(p => p.significant)
      .map(p => p.a + ' vs ' + p.b + '（p=' + p.p + '）').slice(0, 3).join('；')
    return '事后比较：' + (r.method || q.kind) + ' · ' + (r.k || 0) + ' 组 / ' + (r.familySize || 0) + ' 对'
      + '，显著 ' + (r.significantPairs || 0) + ' 对'
      + (sig ? '：' + sig : '')
      + (r.truncated ? '（结果已截断）' : '')
  }
  if (q.op === 'test') {
    const bits = []
    if (r.method) bits.push(r.method)
    if (r.p !== null && r.p !== undefined) bits.push('p=' + r.p)
    if (r.n1 && r.n2) bits.push('n=' + r.n1 + '/' + r.n2)
    else if (r.n) bits.push('n=' + r.n)
    if (r.effect && r.effect.value !== null && r.effect.value !== undefined) bits.push(r.effect.name + '=' + r.effect.value)
    if (r.diffCI) bits.push((r.ciLevel || 95) + '%CI[' + r.diffCI.low + ', ' + r.diffCI.high + ']')
    return '统计检验：' + (r.kind || q.kind) + ' · ' + bits.join('，') + where
  }
  return opName
}

export { TEXT_ENCODINGS, toNumber, normalizeEncodingName }

