/**
 * Host half of research data analysis plugin.
 */

import {
  parseDataFile,
  profileDataset,
  profileToPromptText,
  buildChart,
  extractJsonObject,
  prettyLabel,
  TEXT_ENCODINGS,
} from './compute.js'
import {
  ensureLibrary,
  libraryRoot,
  loadSession,
  newId,
  saveSession,
} from './store.js'

export const name = 'data-analysis'
export const inject = ['llm', 'connection']

export const PREVIEW_PATH = '/api/data-analysis/preview'
export const ANALYZE_PATH = '/api/data-analysis/analyze'
export const CHAT_PATH = '/api/data-analysis/chat'
export const SESSION_PATH = '/api/data-analysis/session'
export const ENCODINGS_PATH = '/api/data-analysis/encodings'

const ANALYZE_SYSTEM = [
  '你是科研数据分析助手。',
  '你会收到宿主程序已经计算好的真实统计摘要。',
  '基于这些真实数字设计可追溯分析步骤、选择图表并给出结论。',
  '严禁编造摘要中不存在的数字；结论必须引用摘要中的具体数值。',
  '只输出一个 JSON 对象，不要 Markdown 前言。',
  '字段 plan 为步骤数组；charts 为图规格数组；conclusions 为结论数组；reply 为简短中文说明。',
  '每个 plan 项含 id,title,method,rationale,resultSummary。',
  '每个 charts 项含 id,type,title,x,y,groupBy,agg,bins,note；type 只能是 bar、line、scatter 或 hist。',
  '每个 conclusions 项含 id,text,basedOn,numbersCited。',
  '图表列名必须来自摘要；agg 可为 count、mean、sum、median、min、max。',
  '探索性分析应覆盖缺失与类型、描述统计、分组比较、相关或分布。',
  '输出尽量简洁：plan 不超过 5 步，charts 不超过 4 个，conclusions 不超过 5 条，每段文字不超过 80 字。',
].join('')

const CHAT_SYSTEM = [
  '你是科研数据分析助手，围绕当前数据集做临时对话。',
  '宿主提供真实统计摘要与已有图表计算结果。不要编造数字。',
  '若用户要求修改图表，在 JSON 的 chartUpdates 中给出；否则 chartUpdates 为空数组。',
  '只输出一个 JSON 对象，含 reply 与 chartUpdates。',
  'chartUpdates 项含 id,action,type,title,x,y,groupBy,agg,bins,note,replaceId。',
  'action 为 create 或 revise；revise 时用 replaceId 指向原图表 id。',
  'reply 用简体中文；数字须来自摘要。',
].join('')

export function apply(ctx) {
  const routes = [
    [PREVIEW_PATH, ['POST'], 'buffered', (req) => handlePreview(req)],
    [ANALYZE_PATH, ['POST'], 'buffered', (req) => handleAnalyze(ctx, req)],
    [CHAT_PATH, ['POST'], 'buffered', (req) => handleChat(ctx, req)],
    [SESSION_PATH, ['GET'], 'buffered', (req) => handleGetSession(req)],
    [ENCODINGS_PATH, ['GET'], 'buffered', () => jsonResponse({ ok: true, encodings: TEXT_ENCODINGS })],
  ]
  for (const [path, methods, requestBody, fetch] of routes) {
    ctx.effect(
      () => ctx.connection.fetch.register({ path, methods, requestBody, fetch }),
      'data-analysis: ' + path,
    )
  }
  ctx.effect(() => {
    void ensureLibrary().catch(() => {})
    return () => {}
  }, 'data-analysis: ensure library')
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function decodeFileBase64(fileBase64) {
  if (typeof fileBase64 !== 'string' || !fileBase64) throw new Error('missing_file')
  const cleaned = fileBase64.includes(',') ? fileBase64.split(',').pop() : fileBase64
  return Buffer.from(cleaned, 'base64')
}

async function streamLlmText(ctx, { provider, model, system, userText, signal, maxTokens }) {
  const call = await ctx.llm.prepareCall({ provider, model, maxTokens: maxTokens || 4096 }, signal)
  const options = {
    ...call.config,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
    signal,
  }
  let text = ''
  let finish = null
  for await (const chunkEvent of call.stream(options)) {
    signal?.throwIfAborted?.()
    if (chunkEvent?.type === 'text-delta' && typeof chunkEvent.text === 'string') text += chunkEvent.text
    if (chunkEvent?.type === 'finish') finish = chunkEvent.reason || null
  }
  if (finish && finish.kind === 'error') {
    const msg = finish.failure && (finish.failure.message || finish.failure.code)
    throw new Error('模型返回错误' + (msg ? '：' + msg : ''))
  }
  return { text: text.trim(), finishKind: finish ? finish.kind : null }
}

async function handlePreview(request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const fileName = typeof body.fileName === 'string' ? body.fileName : 'data.csv'
    const encoding = typeof body.encoding === 'string' && body.encoding ? body.encoding : undefined
    const sheetName = typeof body.sheetName === 'string' ? body.sheetName : undefined
    const delimiter = typeof body.delimiter === 'string' ? body.delimiter : undefined
    let bytes
    try { bytes = decodeFileBase64(body.fileBase64) } catch {
      return jsonResponse({ error: 'missing_file', message: '请先选择数据文件' }, 400)
    }
    if (!bytes.length) return jsonResponse({ error: 'empty_file', message: '文件为空' }, 400)
    const parsed = parseDataFile({ bytes, fileName, encoding, sheetName, delimiter })
    return jsonResponse({
      ok: true,
      kind: parsed.kind,
      encoding: parsed.encoding,
      encodingConfidence: parsed.encodingConfidence,
      detectedEncoding: parsed.detectedEncoding ?? null,
      delimiter: parsed.delimiter,
      sheetNames: parsed.sheetNames,
      activeSheet: parsed.activeSheet,
      columns: parsed.columns,
      rowCount: parsed.rowCount,
      colCount: parsed.colCount,
      previewRows: parsed.previewRows,
      warnings: parsed.warnings,
      hash: parsed.hash,
      supportedEncodings: parsed.supportedEncodings || TEXT_ENCODINGS,
    })
  } catch (error) {
    return jsonResponse({ error: 'preview_failed', message: error instanceof Error ? error.message : String(error) }, 422)
  }
}

function fmtStat(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—'
  const n = Number(v)
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)))
}

function defaultPlan(profile) {
  const steps = [
    { id: 's1', title: '数据概览', method: '描述统计与缺失检查', rationale: '确认样本量、列类型与缺失情况', resultSummary: '共 ' + profile.rowCount + ' 行 ' + profile.colCount + ' 列' },
  ]
  const charts = []
  // Prefer a grouping column with a small number of repeated categories (skip ID-like columns).
  const catCandidates = (profile.columns || []).filter(c => c.type === 'categorical' && c.counts && c.counts.unique >= 2 && c.counts.unique <= 12 && c.counts.unique < profile.rowCount)
  const cat = catCandidates.length ? catCandidates[0].name : null
  const num = profile.numericColumns?.[0]
  const num2 = profile.numericColumns?.[1]
  if (cat) charts.push({ id: 'c1', type: 'bar', title: prettyLabel(cat) + ' 计数', x: cat, agg: 'count', note: '分组样本量' })
  if (num) charts.push({ id: 'c2', type: 'hist', title: prettyLabel(num) + ' 分布', x: num, note: '数值分布' })
  if (num && cat) charts.push({ id: 'c3', type: 'bar', title: '各组' + prettyLabel(num) + '均值（按' + prettyLabel(cat) + '）', x: cat, y: num, agg: 'mean', note: '分组比较' })
  if (num && num2) charts.push({ id: 'c4', type: 'scatter', title: prettyLabel(num) + ' 与 ' + prettyLabel(num2) + ' 的关系', x: num, y: num2, note: '相关散点' })
  const conclusions = []
  for (const col of profile.columns || []) {
    if (col.type === 'numeric' && col.stats) {
      conclusions.push({
        id: 'k-' + col.name,
        text: prettyLabel(col.name) + '：均值 ' + fmtStat(col.stats.mean) + '，标准差 ' + fmtStat(col.stats.std) + '，范围 ' + fmtStat(col.stats.min) + '–' + fmtStat(col.stats.max) + '（n=' + col.stats.count + '）',
        basedOn: ['s1'],
        numbersCited: [col.stats.mean, col.stats.std, col.stats.min, col.stats.max],
      })
    }
  }
  if (profile.correlations?.[0]) {
    const c = profile.correlations[0]
    conclusions.push({ id: 'k-corr', text: prettyLabel(c.a) + ' 与 ' + prettyLabel(c.b) + ' 的 Pearson r = ' + c.r + '（n = ' + c.n + '）', basedOn: ['s1', 'c4'], numbersCited: [c.r, c.n] })
  }
  return { plan: steps, charts, conclusions, reply: '已由插件根据计算结果生成探索性分析（未经模型）。' }
}

function materializeCharts(specs, columns, rows, existingVersions) {
  const charts = []
  const chartVersions = { ...(existingVersions || {}) }
  for (const spec of specs || []) {
    if (!spec || typeof spec !== 'object') continue
    try {
      const chart = buildChart(spec, columns, rows)
      const prev = chartVersions[chart.id] || []
      const version = prev.length + 1
      chart.version = version
      const stamped = { ...chart, version }
      chartVersions[chart.id] = [...prev, stamped]
      charts.push(stamped)
    } catch (error) {
      charts.push({
        id: spec.id || ('err-' + Date.now()),
        title: spec.title || '图表失败',
        error: error instanceof Error ? error.message : String(error),
        version: 1,
      })
    }
  }
  return { charts, chartVersions }
}

async function handleAnalyze(ctx, request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    const fileName = typeof body.fileName === 'string' ? body.fileName : 'data.csv'
    const encoding = typeof body.encoding === 'string' && body.encoding ? body.encoding : undefined
    const sheetName = typeof body.sheetName === 'string' ? body.sheetName : undefined
    const delimiter = typeof body.delimiter === 'string' ? body.delimiter : undefined
    const question = typeof body.question === 'string' ? body.question.trim() : ''
    const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : newId()
    if (!provider || !model) return jsonResponse({ error: 'missing_model', message: '请先选择已配置的模型' }, 400)
    let bytes
    try { bytes = decodeFileBase64(body.fileBase64) } catch {
      return jsonResponse({ error: 'missing_file', message: '请先选择数据文件' }, 400)
    }
    const parsed = parseDataFile({ bytes, fileName, encoding, sheetName, delimiter })
    const profile = profileDataset(parsed.columns, parsed.rows)
    const fileMeta = {
      fileName, kind: parsed.kind, encoding: parsed.encoding, delimiter: parsed.delimiter, activeSheet: parsed.activeSheet,
    }
    const summary = profileToPromptText(profile, fileMeta)
    const userText = [
      '统计摘要（宿主计算，真实数字）：',
      summary,
      '',
      question ? ('用户研究需求：' + question) : '用户未提出具体需求：请做整体探索性分析。',
      '',
      '请输出 JSON。',
    ].join('\n')

    const signal = request.signal
    let raw = ''
    let llmError = null
    let finishKind = null
    try {
      const streamed = await streamLlmText(ctx, { provider, model, system: ANALYZE_SYSTEM, userText, signal, maxTokens: 8192 })
      raw = streamed.text
      finishKind = streamed.finishKind
    } catch (error) {
      llmError = error instanceof Error ? error.message : String(error)
    }

    let planObj = extractJsonObject(raw) || null
    let usedFallback = false
    let fallbackReason = null
    if (!planObj || !Array.isArray(planObj.plan)) {
      usedFallback = true
      fallbackReason = llmError ? '模型调用失败' : (!raw ? '模型没有返回内容' : (finishKind === 'max-tokens' ? '模型输出达到长度上限，被截断，未能得到完整的分析 JSON' : '模型返回的内容不是可用的分析 JSON'))
      planObj = defaultPlan(profile)
    }

    const steps = (planObj.plan || []).map((s, i) => ({
      id: s.id || ('s' + (i + 1)),
      title: s.title || ('步骤 ' + (i + 1)),
      method: s.method || '',
      rationale: s.rationale || '',
      resultSummary: s.resultSummary || '',
    }))

    // Always prepend a host-computed profile step for traceability
    const hostStep = {
      id: 'host-profile',
      title: '宿主数据剖析',
      method: '编码解析、类型推断、描述统计与 Pearson 相关',
      rationale: '所有后续结论与图表数值均来自宿主计算结果，而非模型臆造',
      resultSummary: summary.split('\n').slice(0, 12).join(' | '),
    }
    let mergedSteps = [hostStep, ...steps.filter(s => s.id !== 'host-profile')]
    if (usedFallback) {
      mergedSteps = mergedSteps.map(s => (s.id === 'host-profile' ? s : { ...s, title: s.title + '（插件自动生成，未经模型）' }))
    }

    const { charts, chartVersions } = materializeCharts(planObj.charts || [], parsed.columns, parsed.rows, {})
    let conclusions = Array.isArray(planObj.conclusions) ? planObj.conclusions : defaultPlan(profile).conclusions
    conclusions = conclusions.filter(c => c && typeof c === 'object').map(c => ({ ...c, basedOn: Array.isArray(c.basedOn) ? c.basedOn : (c.basedOn ? [String(c.basedOn)] : []) }))
    let reply = typeof planObj.reply === 'string' ? planObj.reply : '分析完成'
    const fallbackNotice = usedFallback
      ? ('注意：本次结果没有经过模型分析（' + fallbackReason + '）。下面的步骤、图表和结论由插件根据实际计算结果自动生成，不是 AI 给出的结论。')
      : null
    if (usedFallback) {
      conclusions = conclusions.map(c => ({ ...c, source: 'host-fallback' }))
      reply = fallbackNotice
    }

    const meta = await saveSession({
      id: sessionId,
      fileName,
      hash: parsed.hash,
      kind: parsed.kind,
      encoding: parsed.encoding,
      delimiter: parsed.delimiter,
      activeSheet: parsed.activeSheet,
      sheetNames: parsed.sheetNames,
      columns: parsed.columns,
      rowCount: parsed.rowCount,
      colCount: parsed.colCount,
      provider,
      model,
      profile,
      steps: mergedSteps,
      charts,
      chartVersions,
      conclusions,
      chat: [],
      rows: parsed.rows,
      fileBytes: bytes,
    })

    return jsonResponse({
      ok: true,
      sessionId,
      meta,
      profile,
      steps: mergedSteps,
      charts,
      chartVersions,
      conclusions,
      reply,
      llmRaw: raw ? raw.slice(0, 6000) : null,
      finishKind,
      llmError,
      usedFallback,
      fallbackReason,
      fallbackNotice,
      modelUsed: !usedFallback,
      libraryRoot: libraryRoot(),
    })
  } catch (error) {
    if (error?.name === 'AbortError') return jsonResponse({ error: 'aborted', message: '分析已取消' }, 499)
    return jsonResponse({ error: 'analyze_failed', message: error instanceof Error ? error.message : String(error) }, 502)
  }
}

async function handleChat(ctx, request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'invalid_json', message: '请求体必须是 JSON' }, 400)
    const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    const question = typeof body.question === 'string' ? body.question.trim() : ''
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const history = Array.isArray(body.history) ? body.history : []
    if (!provider || !model) return jsonResponse({ error: 'missing_model', message: '请先选择已配置的模型' }, 400)
    if (!question) return jsonResponse({ error: 'missing_question', message: '请输入问题' }, 400)
    if (!sessionId) return jsonResponse({ error: 'missing_session', message: '请先完成数据分析' }, 400)

    const session = await loadSession(sessionId)
    if (!session) return jsonResponse({ error: 'session_not_found', message: '会话不存在，请重新分析' }, 404)

    let rows = session.rows
    let columns = session.columns
    let profile = session.profile
    if (!rows || !columns) {
      if (!session.fileBytes) return jsonResponse({ error: 'session_incomplete', message: '会话缺少数据，请重新加载文件并分析' }, 422)
      const parsed = parseDataFile({
        bytes: session.fileBytes,
        fileName: session.fileName,
        encoding: session.encoding || undefined,
        sheetName: session.activeSheet || undefined,
      })
      rows = parsed.rows
      columns = parsed.columns
      profile = profileDataset(columns, rows)
    }

    const summary = profileToPromptText(profile || profileDataset(columns, rows), {
      fileName: session.fileName,
      kind: session.kind,
      encoding: session.encoding,
      delimiter: session.delimiter,
      activeSheet: session.activeSheet,
    })
    const chartBrief = (session.charts || []).map(c => ({
      id: c.id, title: c.title, type: c.type, version: c.version, computed: c.computed, xLabel: c.xLabel, yLabel: c.yLabel,
    }))

    const histLines = []
    for (const item of history.slice(-8)) {
      if (!item || typeof item !== 'object') continue
      const role = item.role === 'assistant' ? '助手' : '用户'
      const content = typeof item.content === 'string' ? item.content.trim() : ''
      if (content) histLines.push(role + '：' + content)
    }

    const userText = [
      '统计摘要：', summary, '',
      '已有图表：' + JSON.stringify(chartBrief), '',
      '近期对话：', histLines.join('\n') || '（无）', '',
      '用户消息：' + question,
    ].join('\n')

    const signal = request.signal
    let raw = ''
    let llmError = null
    try {
      raw = (await streamLlmText(ctx, { provider, model, system: CHAT_SYSTEM, userText, signal, maxTokens: 4096 })).text
    } catch (error) {
      llmError = error instanceof Error ? error.message : String(error)
    }

    let obj = extractJsonObject(raw)
    let chatFallback = false
    let replyText
    if (obj && typeof obj.reply === 'string') {
      replyText = obj.reply
    } else if (llmError || !raw) {
      chatFallback = true
      obj = { chartUpdates: [] }
      replyText = '模型调用失败（' + (llmError || '模型没有返回内容') + '），本次没有得到模型回答，图表未修改。'
    } else if (obj) {
      replyText = ''
    } else {
      // Model answered in plain text instead of JSON: show its text, no chart changes.
      obj = { chartUpdates: [] }
      replyText = raw
    }
    let charts = session.charts || []
    let chartVersions = session.chartVersions || {}
    const updates = Array.isArray(obj.chartUpdates) ? obj.chartUpdates : []
    const applied = []

    for (const upd of updates) {
      if (!upd || typeof upd !== 'object') continue
      const action = upd.action === 'revise' ? 'revise' : 'create'
      const spec = {
        id: action === 'revise' && upd.replaceId ? upd.replaceId : (upd.id || ('chart-' + Date.now())),
        type: upd.type,
        title: upd.title,
        x: upd.x,
        y: upd.y,
        groupBy: upd.groupBy,
        agg: upd.agg,
        bins: upd.bins,
        note: upd.note || question,
      }
      try {
        const built = buildChart(spec, columns, rows)
        const id = spec.id
        built.id = id
        const prev = chartVersions[id] || []
        built.version = prev.length + 1
        chartVersions[id] = [...prev, built]
        const idx = charts.findIndex(c => c.id === id)
        if (idx >= 0) charts = charts.map((c, i) => (i === idx ? built : c))
        else charts = [...charts, built]
        applied.push({ id, version: built.version, action })
      } catch (error) {
        applied.push({ error: error instanceof Error ? error.message : String(error), action })
      }
    }

    const userMsg = { id: newId(), role: 'user', content: question, createdAt: new Date().toISOString() }
    const assistantMsg = {
      id: newId(),
      role: 'assistant',
      content: replyText,
      createdAt: new Date().toISOString(),
      chartUpdates: applied,
      modelFailed: chatFallback,
    }
    const chat = [...(session.chat || []), userMsg, assistantMsg]

    await saveSession({
      ...session,
      id: sessionId,
      columns,
      rows,
      profile: profile || session.profile,
      charts,
      chartVersions,
      chat,
      provider,
      model,
      fileBytes: session.fileBytes,
    })

    return jsonResponse({
      ok: true,
      sessionId,
      message: assistantMsg,
      charts,
      chartVersions,
      applied,
      llmError,
      modelFailed: chatFallback,
    })
  } catch (error) {
    if (error?.name === 'AbortError') return jsonResponse({ error: 'aborted', message: '对话已取消' }, 499)
    return jsonResponse({ error: 'chat_error', message: error instanceof Error ? error.message : String(error) }, 502)
  }
}

async function handleGetSession(request) {
  try {
    const url = new URL(request.url, 'http://localhost')
    const id = (url.searchParams.get('id') || '').trim()
    if (!id) return jsonResponse({ error: 'missing_id', message: '缺少会话 id' }, 400)
    const session = await loadSession(id)
    if (!session) return jsonResponse({ error: 'not_found', message: '会话不存在' }, 404)
    const { fileBytes, ...rest } = session
    // Sessions saved before basedOn normalization may hold strings; normalize on read for display.
    if (Array.isArray(rest.conclusions)) {
      rest.conclusions = rest.conclusions.filter(c => c && typeof c === 'object').map(c => ({ ...c, basedOn: Array.isArray(c.basedOn) ? c.basedOn : (c.basedOn ? [String(c.basedOn)] : []) }))
    }
    return jsonResponse({ ok: true, session: { ...rest, hasFile: Boolean(fileBytes) }, libraryRoot: libraryRoot() })
  } catch (error) {
    return jsonResponse({ error: 'get_failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

