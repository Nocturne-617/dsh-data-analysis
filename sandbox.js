/**
 * 自定义脚本执行器。
 *
 * 背景：宿主的计算清单是按「动作」组织的（分组、相关、回归、检验…），覆盖不了
 * 「按时间切片看走势、断档、滞后、滑窗」这类由数据形态决定的探索。与其无限往下
 * 加固定动作，不如让模型自己写一段脚本来算，宿主负责真跑、限量、留痕。
 *
 * 分工（重要）：
 * · 脚本里只做「算数」——切片、分组、滑窗、差分、趋势、相关、简单回归。这些量
 *   初等、可复核，且模型自己最清楚该怎么切。
 * · 统计推断（p 值、置信区间、多重比较校正）不放进脚本，仍走宿主那套与 R 对照过
 *   的标准计算。脚本若需要被认可的关键数字，用 expect 声明，宿主会用它自己的算法
 *   复算一遍并在界面上标「已核对」。
 *
 * 安全边界：
 * · vm 里不注入任何宿主对象——数据以 JSON 字符串进 vm、在 vm 内 parse，数学工具
 *   全部在 vm 内用纯 JS 实现。脚本拿不到宿主的数组/函数/对象，也就没有
 *   `x.constructor.constructor('return process')()` 这条逃逸链。
 * · 关闭 codeGeneration（禁止 eval / new Function），脚本必须同步执行，死循环由
 *   vm 的超时中断。
 * · 输出有量级上限，避免一次脚本把几十万行灌进模型上下文和档案。
 *
 * 这不是操作系统级隔离，但也不假装是：每段脚本原文都落盘，可事后审查。
 */
import vm from 'node:vm'

export const CUSTOM_TIMEOUT_MS = 5000
export const MAX_CUSTOM_SCRIPT_CHARS = 20000
export const MAX_CUSTOM_SCALARS = 40
export const MAX_CUSTOM_TABLES = 6
export const MAX_CUSTOM_TABLE_ROWS = 200
export const MAX_CUSTOM_SERIES = 6
export const MAX_CUSTOM_SERIES_POINTS = 4000
export const MAX_CUSTOM_EXPECT = 8
export const MAX_CUSTOM_NOTES = 10
export const MAX_CUSTOM_OUTPUT_BYTES = 256 * 1024

/**
 * vm 内预置的计算工具。全部是纯函数、只依赖参数与标准库，不引用宿主。
 * 时间处理单独给一套：宿主判定为「日期」的列在数值通道里是死的，脚本这条路
 * 恰恰要能读时间。
 */
const PRELUDE = String.raw`
function toNum(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  var s = String(v).trim();
  if (!s) return null;
  var n = Number(s.replace(/,/g, ''));
  return isFinite(n) ? n : null;
}
function numeric(arr) {
  var out = [], list = arr || [];
  for (var i = 0; i < list.length; i += 1) {
    var v = toNum(list[i]);
    if (v !== null) out.push(v);
  }
  return out;
}
// 提示词里写的是 num / nums；实现原名是 toNum / numeric。两边都留着，照提示词写也能跑。
var num = toNum;
var nums = numeric;
function col(rows, name) {
  var out = [];
  for (var i = 0; i < rows.length; i += 1) out.push(rows[i] ? rows[i][name] : null);
  return out;
}
function pair(rows, xName, yName) {
  var xs = [], ys = [];
  for (var i = 0; i < rows.length; i += 1) {
    var a = toNum(rows[i] ? rows[i][xName] : null);
    var b = toNum(rows[i] ? rows[i][yName] : null);
    if (a === null || b === null) continue;
    xs.push(a); ys.push(b);
  }
  return { x: xs, y: ys };
}
function groupBy(rows, key) {
  var pick = typeof key === 'function' ? key : function (r) { return r ? r[key] : null; };
  var order = [], map = Object.create(null);
  for (var i = 0; i < rows.length; i += 1) {
    var k = pick(rows[i], i);
    var kk = k === null || k === undefined ? '' : String(k);
    if (!map[kk]) { map[kk] = []; order.push(kk); }
    map[kk].push(rows[i]);
  }
  return order.map(function (k) { return { key: k, rows: map[k], n: map[k].length }; });
}
function sum(values) { var a = numeric(values), s = 0; for (var i = 0; i < a.length; i += 1) s += a[i]; return a.length ? s : null; }
function count(values) { return numeric(values).length; }
function mean(values) { var s = sum(values); return s === null ? null : s / numeric(values).length; }
function sd(values) {
  var a = numeric(values);
  if (a.length < 2) return null;
  var m = mean(a), s = 0;
  for (var i = 0; i < a.length; i += 1) s += (a[i] - m) * (a[i] - m);
  return Math.sqrt(s / (a.length - 1));
}
function quantile(values, p) {
  var a = numeric(values).slice().sort(function (m, n) { return m - n; });
  if (!a.length) return null;
  var q = typeof p === 'number' && p >= 0 && p <= 1 ? p : 0.5;
  var pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? a[lo] : a[lo] + (a[hi] - a[lo]) * (pos - lo);
}
function median(values) { return quantile(values, 0.5); }
function min(values) { var a = numeric(values); if (!a.length) return null; var m = a[0]; for (var i = 1; i < a.length; i += 1) if (a[i] < m) m = a[i]; return m; }
function max(values) { var a = numeric(values); if (!a.length) return null; var m = a[0]; for (var i = 1; i < a.length; i += 1) if (a[i] > m) m = a[i]; return m; }
function pearson(xs, ys) {
  var x = [], y = [];
  for (var i = 0; i < xs.length; i += 1) {
    var a = toNum(xs[i]), b = toNum(ys[i]);
    if (a === null || b === null) continue;
    x.push(a); y.push(b);
  }
  var n = x.length;
  if (n < 3) return { r: null, n: n };
  var mx = mean(x), my = mean(y), sxy = 0, sxx = 0, syy = 0;
  for (var j = 0; j < n; j += 1) {
    var dx = x[j] - mx, dy = y[j] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (!sxx || !syy) return { r: null, n: n };
  return { r: sxy / Math.sqrt(sxx * syy), n: n };
}
function ranks(values) {
  var a = numeric(values);
  var idx = a.map(function (v, i) { return { v: v, i: i }; }).sort(function (m, n) { return m.v - n.v; });
  var out = new Array(a.length);
  for (var i = 0; i < idx.length; i += 1) out[idx[i].i] = i + 1;
  return out;
}
function spearman(xs, ys) {
  var x = [], y = [];
  for (var i = 0; i < xs.length; i += 1) {
    var a = toNum(xs[i]), b = toNum(ys[i]);
    if (a === null || b === null) continue;
    x.push(a); y.push(b);
  }
  if (x.length < 3) return { r: null, n: x.length };
  return pearson(ranks(x), ranks(y));
}
// 单变量最小二乘：返回斜率、截距与 R²，足够判断「在升还是在降」。
function fit(xs, ys) {
  var p = pair(xs.map(function (v, i) { return { x: v, y: ys[i] }; }), 'x', 'y');
  var n = p.x.length;
  if (n < 3) return { slope: null, intercept: null, r2: null, n: n };
  var mx = mean(p.x), my = mean(p.y), sxy = 0, sxx = 0, syy = 0;
  for (var i = 0; i < n; i += 1) {
    var dx = p.x[i] - mx, dy = p.y[i] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (!sxx) return { slope: null, intercept: null, r2: null, n: n };
  var slope = sxy / sxx;
  return { slope: slope, intercept: my - slope * mx, r2: syy ? (sxy * sxy) / (sxx * syy) : null, n: n };
}
// 多元 OLS（正规方程 + 高斯消元）。只给系数与 R²，不做推断。
function ols(y, xs) {
  var names = Object.keys(xs || {});
  if (!names.length) return { error: '至少给一个自变量' };
  var rows = [], yv = [];
  for (var i = 0; i < y.length; i += 1) {
    var yy = toNum(y[i]);
    if (yy === null) continue;
    var row = [1], ok = true;
    for (var j = 0; j < names.length; j += 1) {
      var v = toNum(xs[names[j]][i]);
      if (v === null) { ok = false; break; }
      row.push(v);
    }
    if (!ok) continue;
    rows.push(row); yv.push(yy);
  }
  var n = rows.length, k = names.length + 1;
  if (n < k + 1) return { error: '有效样本不足（n=' + n + '）' };
  var xtx = [], xty = [];
  for (var a = 0; a < k; a += 1) {
    xtx.push(new Array(k).fill(0)); xty.push(0);
    for (var b = 0; b < k; b += 1) {
      var s = 0; for (var r = 0; r < n; r += 1) s += rows[r][a] * rows[r][b];
      xtx[a][b] = s;
    }
    var t = 0; for (var rr = 0; rr < n; rr += 1) t += rows[rr][a] * yv[rr];
    xty[a] = t;
  }
  var m = xtx.map(function (row, idx) { return row.concat([xty[idx]]); });
  for (var c = 0; c < k; c += 1) {
    var piv = c;
    for (var d = c + 1; d < k; d += 1) if (Math.abs(m[d][c]) > Math.abs(m[piv][c])) piv = d;
    if (Math.abs(m[piv][c]) < 1e-12) return { error: '自变量之间存在完全共线，无法求解' };
    var tmp = m[c]; m[c] = m[piv]; m[piv] = tmp;
    for (var e = 0; e < k; e += 1) {
      if (e === c) continue;
      var f = m[e][c] / m[c][c];
      if (!f) continue;
      for (var g = c; g <= k; g += 1) m[e][g] -= f * m[c][g];
    }
  }
  var beta = m.map(function (row, idx) { return row[k] / row[idx]; });
  var my2 = mean(yv), ssTot = 0, ssRes = 0;
  for (var h = 0; h < n; h += 1) {
    var pred = beta[0];
    for (var q = 0; q < names.length; q += 1) pred += beta[q + 1] * rows[h][q + 1];
    ssRes += (yv[h] - pred) * (yv[h] - pred);
    ssTot += (yv[h] - my2) * (yv[h] - my2);
  }
  var terms = [{ name: '截距', coef: beta[0] }];
  for (var w = 0; w < names.length; w += 1) terms.push({ name: names[w], coef: beta[w + 1] });
  return { terms: terms, r2: ssTot ? 1 - ssRes / ssTot : null, n: n };
}
// 时间：支持 'YYYY-MM-DD HH:mm:ss'、'YYYY/MM/DD HH:mm'、ISO、'YYYY-MM-DD' 等常见写法。
function parseTime(text) {
  if (text === null || text === undefined) return null;
  if (text instanceof Date) return text.getTime();
  if (typeof text === 'number') return isFinite(text) ? text : null;
  var s = String(text).trim();
  if (!s) return null;
  var m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) {
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
  }
  var t = Date.parse(s.replace(' ', 'T'));
  return isNaN(t) ? null : t;
}
function hourKey(text) {
  var t = parseTime(text);
  return t === null ? null : t - (t % 3600000);
}
// 按给定毫秒宽度对齐时间戳：3600000=小时，86400000=天，600000=10 分钟。
function bucketTime(text, widthMs) {
  var t = parseTime(text);
  if (t === null) return null;
  var w = typeof widthMs === 'number' && widthMs > 0 ? widthMs : 3600000;
  return t - (t % w);
}
function formatTime(ms, pattern) {
  if (ms === null || ms === undefined) return '';
  var d = new Date(ms);
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var md = pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  var hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  if (pattern === 'date') return d.getFullYear() + '-' + md;
  if (pattern === 'time') return hm;
  if (pattern === 'hm') return hm;
  return md + ' ' + hm;
}
function diff(values) {
  var a = numeric(values), out = [];
  for (var i = 1; i < a.length; i += 1) out.push(a[i] - a[i - 1]);
  return out;
}
function smooth(values, window) {
  var a = numeric(values), w = Math.max(2, Math.floor(window || 3)), out = [];
  for (var i = 0; i < a.length; i += 1) {
    var lo = Math.max(0, i - Math.floor(w / 2)), hi = Math.min(a.length - 1, i + Math.floor(w / 2));
    var s = 0; for (var j = lo; j <= hi; j += 1) s += a[j];
    out.push(s / (hi - lo + 1));
  }
  return out;
}
function autocorr(values, lag) {
  var a = numeric(values), k = Math.max(1, Math.floor(lag || 1));
  if (a.length <= k + 2) return null;
  return pearson(a.slice(0, a.length - k), a.slice(k)).r;
}
function round(v, digits) {
  if (v === null || v === undefined || typeof v !== 'number') return v;
  var p = Math.pow(10, typeof digits === 'number' ? digits : 4);
  return Math.round(v * p) / p;
}
`

/** 把脚本产出的任意东西收敛成固定形状，并裁到量级上限。 */
export function normalizeOutput(raw, columns) {
  const known = new Set(columns)
  const warnings = []
  const out = { scalars: [], tables: [], series: [], expect: [], notes: [] }
  if (!raw || typeof raw !== 'object') return { out, warnings }

  const pushNumber = (label, value) => {
    if (out.scalars.length >= MAX_CUSTOM_SCALARS) return
    const isNum = typeof value === 'number' && Number.isFinite(value)
    const num = isNum ? value : Number(String(value).replace(/,/g, ''))
    out.scalars.push({
      label: String(label).slice(0, 60),
      value: Number.isFinite(num) ? Math.round(num * 1e6) / 1e6 : String(value ?? '').slice(0, 120),
    })
  }
  if (Array.isArray(raw.scalars)) {
    for (const item of raw.scalars) {
      if (item && typeof item === 'object') pushNumber(item.label ?? item.name ?? ('值' + out.scalars.length), item.value)
      else pushNumber('值' + out.scalars.length, item)
    }
  } else if (raw.scalars && typeof raw.scalars === 'object') {
    for (const [label, value] of Object.entries(raw.scalars)) pushNumber(label, value)
  }

  const readPoints = (points) => {
    const list = []
    for (const p of Array.isArray(points) ? points : []) {
      if (list.length >= MAX_CUSTOM_SERIES_POINTS) break
      let x, y
      if (Array.isArray(p)) { x = p[0]; y = p[1] } else if (p && typeof p === 'object') { x = p.x; y = p.y } else continue
      if (x === undefined || x === null) continue
      const num = Number(y)
      if (!Number.isFinite(num)) continue
      list.push({ x: typeof x === 'number' ? x : String(x).slice(0, 40), y: num })
    }
    return list
  }
  for (const s of Array.isArray(raw.series) ? raw.series : []) {
    if (out.series.length >= MAX_CUSTOM_SERIES) break
    const points = readPoints(s && s.points)
    if (!points.length) continue
    out.series.push({
      name: String((s && s.name) || ('序列' + (out.series.length + 1))).slice(0, 40),
      xLabel: String((s && s.xLabel) || '').slice(0, 30),
      yLabel: String((s && s.yLabel) || '').slice(0, 30),
      points,
    })
  }

  for (const t of Array.isArray(raw.tables) ? raw.tables : []) {
    if (out.tables.length >= MAX_CUSTOM_TABLES) break
    if (!t || typeof t !== 'object') continue
    const cols = (Array.isArray(t.columns) ? t.columns : []).map(c => String(c).slice(0, 40))
    const body = (Array.isArray(t.rows) ? t.rows : []).slice(0, MAX_CUSTOM_TABLE_ROWS).map((row) => {
      if (Array.isArray(row)) return row.map(v => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : String(v ?? '').slice(0, 80)))
      if (row && typeof row === 'object') return cols.map(c => (typeof row[c] === 'number' ? Math.round(row[c] * 1e6) / 1e6 : String(row[c] ?? '').slice(0, 80)))
      return [String(row ?? '').slice(0, 80)]
    })
    if (!cols.length || !body.length) continue
    out.tables.push({ title: String(t.title || ('表' + (out.tables.length + 1))).slice(0, 50), columns: cols, rows: body })
  }

  // expect 是「请用标准计算复核这个数」的声明。复核不了的会明确回报，不静默丢。
  for (const e of Array.isArray(raw.expect) ? raw.expect : []) {
    if (out.expect.length >= MAX_CUSTOM_EXPECT) break
    if (!e || typeof e !== 'object') continue
    const kind = String(e.kind || '').trim()
    const value = Number(e.value)
    if (!kind || !Number.isFinite(value)) continue
    const item = { kind, value }
    for (const key of ['column', 'x', 'y', 'method']) {
      if (e[key]) item[key] = String(e[key])
    }
    if (item.column && !known.has(item.column)) { warnings.push('复核点跳过：列「' + item.column + '」不在数据中'); continue }
    if ((item.x && !known.has(item.x)) || (item.y && !known.has(item.y))) { warnings.push('复核点跳过：列不在数据中'); continue }
    out.expect.push(item)
  }

  const notes = Array.isArray(raw.notes) ? raw.notes : (raw.notes ? [raw.notes] : [])
  for (const n of notes.slice(0, MAX_CUSTOM_NOTES)) {
    const text = String(n ?? '').trim()
    if (text) out.notes.push(text.slice(0, 200))
  }

  const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
  if (bytes > MAX_CUSTOM_OUTPUT_BYTES) {
    warnings.push('脚本返回的内容过大（' + Math.round(bytes / 1024) + ' KB），已只保留前几项')
    out.tables = out.tables.slice(0, 2).map(t => ({ ...t, rows: t.rows.slice(0, 50) }))
    out.series = out.series.map(s => ({ ...s, points: s.points.slice(0, 500) }))
  }
  return { out, warnings }
}

/**
 * 跑一段脚本。
 * @param {object} options
 * @param {string} options.code 模型写的脚本（同步，用 out({...}) 交付结果）
 * @param {Array<object>} options.rows 已按条件过滤过的数据行
 * @param {Array<string>} options.columns 列名
 * @param {number} [options.timeoutMs]
 * @returns {{ok:boolean, value?:object, error?:string, ms:number, logs:string[]}}
 */
export function runCustomScript({ code, rows, columns, timeoutMs = CUSTOM_TIMEOUT_MS }) {
  const started = Date.now()
  const text = String(code || '').trim()
  if (!text) return { ok: false, error: '脚本为空', ms: 0, logs: [] }
  if (text.length > MAX_CUSTOM_SCRIPT_CHARS) {
    return { ok: false, error: '脚本过长（' + text.length + ' 字符，上限 ' + MAX_CUSTOM_SCRIPT_CHARS + '）', ms: 0, logs: [] }
  }

  const sandbox = Object.create(null)
  // 数据以 JSON 文本进 vm、在 vm 内 parse：脚本拿到的数组与对象属于 vm 自己的
  // realm，不会顺着宿主的 constructor 链摸到宿主运行时。这里传的是字符串原始值，
  // 装箱时用的是 vm 自己的 String，不构成逃逸面。
  sandbox.__raw = JSON.stringify({ rows, columns })
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  })

  const source = [
    '(function () {',
    '  "use strict";',
    '  var data = JSON.parse(__raw);',
    '  var rows = data.rows;',
    '  var columns = data.columns;',
    '  var logs = [];',
    '  function log() {',
    '    var parts = [];',
    '    for (var i = 0; i < arguments.length; i += 1) {',
    '      var v = arguments[i];',
    '      parts.push(typeof v === "string" ? v : JSON.stringify(v));',
    '    }',
    '    if (logs.length < 20) logs.push(parts.join(" "));',
    '  }',
    '  var __out = null;',
    '  function out(o) { __out = o; }',
    PRELUDE,
    '  var __ret = (function () {',
    text,
    '\n  }).call(null);',
    '  return { out: __out, ret: __ret, logs: logs };',
    '})()',
  ].join('\n')

  let box
  try {
    // 整段（含用户脚本）一次性执行，超时才能真正盖住死循环。
    box = new vm.Script(source, { filename: 'custom-script.js' })
      .runInContext(context, { timeout: timeoutMs, displayErrors: false })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/Script execution timed out|timed out/i.test(message)) {
      return {
        ok: false,
        error: '脚本执行超过 ' + Math.round(timeoutMs / 1000) + ' 秒被中止：检查是否有死循环，或先把数据缩到需要的子集再算',
        ms: Date.now() - started,
        logs: [],
      }
    }
    if (error && (error.name === 'SyntaxError' || error.name === 'EvalError')) {
      return { ok: false, error: '脚本语法有问题：' + message, ms: Date.now() - started, logs: [] }
    }
    return { ok: false, error: '脚本运行出错：' + message, ms: Date.now() - started, logs: [] }
  }

  let raw
  try {
    raw = JSON.parse(JSON.stringify(box && box.out !== null && box.out !== undefined ? box.out : (box ? box.ret : null)) ?? 'null')
  } catch (error) {
    return {
      ok: false,
      error: '脚本返回的内容无法序列化（' + (error instanceof Error ? error.message : String(error)) + '）：请只返回数字、字符串、数组和普通对象',
      ms: Date.now() - started,
      logs: [],
    }
  }
  const logs = Array.isArray(box?.logs) ? Array.from(box.logs).map(String) : []
  if (raw === null || raw === undefined) {
    return {
      ok: false,
      error: '脚本没有产出结果：请把要交付的内容用 out({ scalars, tables, series, notes }) 输出',
      ms: Date.now() - started,
      logs,
    }
  }
  const { out, warnings } = normalizeOutput(raw, columns)
  if (!out.scalars.length && !out.tables.length && !out.series.length && !out.notes.length) {
    return {
      ok: false,
      error: '脚本返回的内容里没有可用的标量、表格或序列：请在 out({...}) 里给出至少一项结果',
      ms: Date.now() - started,
      logs,
    }
  }
  return { ok: true, value: { ...out, warnings }, ms: Date.now() - started, logs }
}