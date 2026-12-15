/**
 * 优化诊断材料。
 *
 * 这份东西不是给读结论的人看的，是给「改这个插件的人」看的：为什么这次分析浅、
 * 为什么模型没按提示词走、慢在哪一步、换台机器还复现吗。所以它必须回答四件事：
 *
 *   1. 模型当时看到了什么（提示词全文、每轮注入的紧凑结果、预算剩余）
 *   2. 模型实际吐了什么（原始文本、解析是否成功、哪些 evidence 被越界丢掉）
 *   3. 时间花在哪（每轮 LLM、每条计算、解析、落盘的耗时与预算快照）
 *   4. 环境是什么（版本、平台、解析参数、编码判定过程、列类型判定依据）
 *
 * 导出时统一放进「优化诊断/」目录，与数据、报告、图表分开，不干扰正常查阅。
 * 字段带 schema 版本，跨版本对比时先看版本号再看数字。
 */
import { readFileSync } from 'node:fs'
import { homedir, platform, arch, release } from 'node:os'

export const DIAGNOSTICS_SCHEMA = 1
// 每份档案最多留这么多次运行的 trace：够对比「改提示词前后」，又不至于把磁盘塞满
export const MAX_TRACE_FILES = 8
// 单段文本（系统提示 / 用户消息 / 模型原始输出）的落盘上限
export const MAX_TEXT_CHARS = 200000

function readPackageMeta() {
  try {
    const url = new URL('./package.json', import.meta.url)
    return JSON.parse(readFileSync(url, 'utf8'))
  } catch { return {} }
}

export const PLUGIN_VERSION = String(readPackageMeta().version || '0.0.0')

/**
 * 把本机绝对路径换成占位符。诊断材料要能贴给别人看，路径里的用户名不该跟着走。
 */
export function redactText(value) {
  let text = String(value ?? '')
  if (!text) return text
  // Windows：C:\Users\xxx\... → <HOME>\...
  text = text.replace(/[A-Za-z]:\\Users\\[^\\/\s"']+/g, '<HOME>')
  // POSIX：/home/xxx、/Users/xxx → <HOME>
  text = text.replace(/\/(?:home|Users)\/[^/\s"']+/g, '<HOME>')
  const home = homedir()
  if (home && home.length > 3) text = text.split(home).join('<HOME>')
  return text
}

/**
 * 裁剪超长文本。诊断材料宁可留「截断标记 + 原长度」也不要静默丢内容：
 * 没有这个标记，事后无法判断「模型当时就只说了这么点」还是「导出时被砍了」。
 */
export function clipText(value, max = MAX_TEXT_CHARS) {
  const text = value == null ? '' : String(value)
  const chars = text.length
  if (chars <= max) return { text: redactText(text), chars, truncated: false }
  return { text: redactText(text.slice(0, max)), chars, truncated: true }
}

/** 运行环境与插件身份：换机器、换 dsh 版本、换构建产物时，这一节会变。 */
export function runtimeSnapshot(extra = {}) {
  return {
    schema: DIAGNOSTICS_SCHEMA,
    pluginVersion: PLUGIN_VERSION,
    node: process.version,
    platform: platform(),
    arch: arch(),
    osRelease: release(),
    // 构建产物的体积与时间：判断「跑的是不是最新构建」最快的线索
    clientSize: extra.clientSize ?? null,
    clientBuiltAt: extra.clientBuiltAt ?? null,
    dshVersion: extra.dshVersion ?? null,
  }
}

/**
 * 解析与列类型判定明细：这是「数据理解」这一层的诊断。
 * profile 里已有的东西不重复抄（完整 profile 在 analysis.json / profile.json），
 * 这里只补「模型看不到、但排查时最想知道」的那部分。
 */
export function parseDiagnostics({ fileMeta, parsed, profile, columnTypes, parsedFromCache }) {
  return {
    file: {
      name: fileMeta.fileName,
      kind: fileMeta.kind,
      encoding: fileMeta.encoding,
      delimiter: fileMeta.delimiter,
      delimiterRaw: fileMeta.delimiterRaw ?? null,
      sheet: fileMeta.activeSheet ?? null,
      sheets: parsed.sheetNames || null,
    },
    encoding: {
      // 原判与终判分开记：chardet 误判 UTF-8 曾经把列名变成乱码，事后必须能看出这一步
      detected: parsed.detectedEncoding ?? null,
      final: parsed.encoding ?? null,
      confidence: parsed.encodingConfidence ?? null,
      overridden: Boolean(parsed.detectedEncoding && parsed.encoding && parsed.detectedEncoding !== parsed.encoding),
    },
    shape: { rows: parsed.rowCount, cols: parsed.colCount, hash: parsed.hash ?? null },
    parsedFromCache: Boolean(parsedFromCache),
    warnings: parsed.warnings || [],
    columns: (profile.columns || []).map((c) => ({
      name: c.name,
      type: c.type,
      detectedType: c.detectedType,
      declaredType: c.declaredType ?? null,
      missing: c.missing,
      missingRate: c.missingRate,
      // 数值列里「看着像数、其实没进统计」的样本：toNumber 的口径问题全靠这几条定位
      excluded: c.excluded ?? null,
      excludedExamples: c.excludedExamples || null,
      dateRange: c.dates ? { min: c.dates.min, max: c.dates.max, spanDays: c.dates.spanDays } : null,
    })),
    columnTypes: columnTypes && Object.keys(columnTypes).length ? columnTypes : null,
  }
}

/**
 * 每轮模型的往返记录。system 角色（首轮/续轮/收尾）是关键字段：
 * 「模型没做深入分析」的时候，第一个要确认的就是这一轮到底是哪套提示词。
 */
export function roundRecord({ round, role, system, userText, raw, finishKind, parse, budget, startedAt, ms, error, maxTokens, reasoningEffort, model }) {
  return {
    round,
    role,
    model: model ?? null,
    reasoningEffort: reasoningEffort ?? null,
    maxTokens: maxTokens ?? null,
    budget,
    startedAt: new Date(startedAt).toISOString(),
    ms,
    finishKind: finishKind ?? null,
    error: error ? redactText(error) : null,
    system: clipText(system),
    userText: clipText(userText),
    output: clipText(raw),
    parse,
  }
}

/**
 * 一次运行的汇总。这是「基线」的主体：同一个数据集、同一个模型，改完提示词再跑一次，
 * 把两份基线并排看，就知道改动到底影响了什么。
 */
export function analysisBaseline({ session, status, steps, charts, conclusions, queries, elapsedMs }) {
  const all = Array.isArray(steps) ? steps : []
  // 宿主剖析步永远没有 evidence（它就是证据本身）。放进分母会让覆盖率天然偏低、
  // 也就失去对比意义，所以单独计数，覆盖率只算模型给出的步骤。
  const hostSteps = all.filter(s => s && s.id === 'host-profile').length
  const list = all.filter(s => s && s.id !== 'host-profile')
  const withEvidence = list.filter(s => s && s.evidence && s.evidence.length > 0).length
  const customQueries = (queries || []).filter(q => q && q.result && q.result.op === 'custom')
  const checks = customQueries.flatMap(q => q.result.checks || [])
  return {
    schema: DIAGNOSTICS_SCHEMA,
    rounds: status?.rounds ?? null,
    queries: Array.isArray(queries) ? queries.length : 0,
    queryErrors: (queries || []).filter(q => q && q.error).length,
    customRuns: customQueries.length,
    customChecks: { total: checks.length, failed: checks.filter(c => c && c.ok === false).length },
    steps: list.length,
    hostSteps,
    stepsWithEvidence: withEvidence,
    // 覆盖率是「模型给出的步骤有没有绑在真实计算上」的直接指标，掉了就说明它在空口说
    evidenceCoverage: list.length ? Number((withEvidence / list.length).toFixed(3)) : null,
    charts: Array.isArray(charts) ? charts.length : 0,
    chartDegrades: Array.isArray(charts) ? charts.filter(c => c && c.degraded).length : 0,
    conclusions: Array.isArray(conclusions) ? conclusions.length : 0,
    finishKind: status?.finishKind ?? null,
    usedFallback: Boolean(status?.usedFallback),
    outputTruncated: Boolean(status?.outputTruncated),
    llmError: status?.llmError ?? null,
    elapsedMs: elapsedMs ?? null,
    data: session ? { fileName: session.fileName, rows: session.rowCount, cols: session.colCount, hash: session.hash ?? null } : null,
    model: session ? { provider: session.provider ?? null, model: session.model ?? null, reasoningEffort: session.reasoningEffort ?? null } : null,
  }
}

/** 事件流：降级、兜底、截断、停止、并发拦截这类「不是正常路径」的时刻。 */
export function eventRecord(kind, detail = {}) {
  return { at: new Date().toISOString(), kind, ...detail }
}

/** 时间线一行：阶段、起止、耗时。 */
export function timelineRecord(phase, startedAt, finishedAt, detail = {}) {
  const start = typeof startedAt === 'number' ? startedAt : Date.parse(startedAt)
  const end = typeof finishedAt === 'number' ? finishedAt : Date.parse(finishedAt)
  return {
    phase,
    startedAt: new Date(start).toISOString(),
    ms: Number.isFinite(end - start) ? end - start : null,
    ...detail,
  }
}

/** 把一轮的 userText 拆成「系统给的 + 宿主注入的」两段，便于看清预算话术是怎么写进去的。 */
export function splitInjectedText(userText) {
  const text = String(userText || '')
  const marker = '宿主已执行你的查询，真实结果如下'
  const at = text.indexOf(marker)
  if (at < 0) return { base: text, injected: null }
  return { base: text.slice(0, at).trimEnd(), injected: text.slice(at) }
}
/**
 * 前端构建产物的体积与修改时间。判断「用户跑的是不是最新构建」最快的线索：
 * 报上来的 clientSize 和仓库里的对不上，说明他装的是旧包，后面的现象都不必再猜。
 */
export async function clientBuildInfo() {
  try {
    const { stat } = await import('node:fs/promises')
    const st = await stat(new URL('./client.js', import.meta.url))
    return { clientSize: st.size, clientBuiltAt: st.mtime.toISOString() }
  } catch { return {} }
}