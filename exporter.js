/**
 * 档案导出：把一次分析里的原始数据、结果与执行轨迹打包成一个 zip。
 *
 * 设计原则与插件其他地方一致：**导出的东西必须能独立复现**。
 * 所以除了一份给人看的 report.md，还一定有原始文件、逐条真实计算的 queries.jsonl、
 * 以及完整的 analysis.json（steps / charts / conclusions / chat 原样保留）。
 * 少任何一样，读者就只能相信结论，无法自行核对。
 *
 * zip 用 node:zlib 手写（store / deflate 两种方式），不引入第三方依赖：
 * 插件本身只有 dsh 与 xlsx 两个外部依赖，为一个导出功能再加一个 zip 库不值得。
 */
import { deflateRawSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'

const FALLBACK_VERSION = '1.0.0'

// 与 package.json 的 version 同源；读不到时退回常量，导出不会因为读文件失败而整体失败。
let pluginVersion = FALLBACK_VERSION
try {
  const pkgPath = new URL('./package.json', import.meta.url)
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
  if (typeof pkg.version === 'string' && pkg.version.trim()) pluginVersion = pkg.version.trim()
} catch {
  pluginVersion = FALLBACK_VERSION
}

export function exportedVersion() {
  return pluginVersion
}

// ---------- zip ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

function dosTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const year = Math.max(1980, d.getFullYear())
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
  const day = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time, day }
}

/**
 * @param {{path: string, data: Buffer|string}[]} entries
 * @returns {Buffer}
 */
export function zipBytes(entries) {
  const now = new Date()
  const { time, day } = dosTime(now)
  const locals = []
  const centrals = []
  let offset = 0
  let rawTotal = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(String(entry.path), 'utf8')
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8')
    rawTotal += raw.length
    const deflated = deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const payload = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const crc = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    // bit 11：文件名用 UTF-8，中文目录名在解压工具里才不会乱码
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(day, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(day, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)

    offset += local.length + nameBuf.length + payload.length
  }
  const centralSize = centrals.reduce((sum, buf) => sum + buf.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, ...centrals, end])
}

// ---------- 文本内容 ----------

// 文件名里不允许出现路径分隔符与 Windows 保留字符；长度也要收敛，否则压缩包内条目名会离谱地长
function safeName(value, fallback = '未命名', maxLength = 80) {
  const cleaned = String(value ?? '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const text = cleaned || fallback
  return text.length > maxLength ? text.slice(0, maxLength).trim() : text
}

function fmt(value, digits = 4) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return ''
    if (Number.isInteger(value)) return String(value)
    if (value !== 0 && (Math.abs(value) < 1e-3 || Math.abs(value) >= 1e6)) return value.toExponential(3)
    return String(Number(value.toFixed(digits)))
  }
  return String(value)
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

// 给人看的类型名：内部值是 numeric/categorical/date，直接写进 CSV 读者还得再猜一次
function typeLabel(type) {
  if (type === 'numeric') return '数值'
  if (type === 'categorical') return '类别'
  if (type === 'date') return '日期'
  return type ? String(type) : ''
}

function columnsCsv(session) {
  const profile = session.profile
  const byName = new Map()
  for (const col of (profile && Array.isArray(profile.columns) ? profile.columns : [])) byName.set(col.name, col)
  const header = ['列名', '类型', '非空数', '缺失数', '缺失率', '均值', '标准差', '最小', '中位', '最大', '取值数', '高频取值']
  const lines = [header.join(',')]
  for (const name of (session.columns || [])) {
    const col = byName.get(name) || {}
    const stats = col.stats || null
    const counts = col.counts || null
    lines.push([
      name,
      col.type ? typeLabel(col.type) : '',
      col.nonEmpty ?? '',
      col.missing ?? '',
      col.missingRate ?? '',
      stats ? fmt(stats.mean) : '',
      stats ? fmt(stats.std) : '',
      stats ? fmt(stats.min) : '',
      stats ? fmt(stats.median) : '',
      stats ? fmt(stats.max) : '',
      counts ? counts.unique : '',
      counts && counts.top ? counts.top.map(t => t.value + '(' + t.count + ')').join(' ') : '',
    ].map(csvCell).join(','))
  }
  return lines.join('\n') + '\n'
}

function profileSummary(session) {
  const profile = session.profile
  if (!profile || !Array.isArray(profile.columns)) return []
  const lines = []
  for (const col of profile.columns) {
    const head = '- ' + col.name + '（' + (col.type ? typeLabel(col.type) : '未知') + '）'
    if (col.type === 'numeric' && col.stats) {
      const s = col.stats
      lines.push(head + '：非空 ' + s.count + '，均值 ' + fmt(s.mean, 3) + '，标准差 ' + fmt(s.std, 3)
        + '，范围 ' + fmt(s.min, 3) + '–' + fmt(s.max, 3) + (col.excluded ? '，另有 ' + col.excluded + ' 个非空值无法解析为数值' : ''))
    } else if (col.counts) {
      const top = (col.counts.top || []).slice(0, 5).map(t => t.value + '(' + t.count + ')').join('、')
      lines.push(head + '：唯一值 ' + col.counts.unique + '，高频 ' + (top || '—') + '，缺失率 ' + fmt(col.missingRate, 4))
    } else {
      lines.push(head + '：缺失率 ' + fmt(col.missingRate, 4))
    }
  }
  return lines
}

function logAxisLabel(log) {
  if (!log) return ''
  if (typeof log === 'string') return log
  if (typeof log === 'object') {
    const parts = []
    if (log.x) parts.push('x')
    if (log.y) parts.push('y')
    return parts.join('')
  }
  return ''
}

function chartSpecLine(chart) {
  const parts = ['类型 ' + (chart.type || '')]
  const computed = chart.computed || {}
  if (computed.source === 'custom') {
    parts.push('数据来自自定义计算')
    if (computed.points) parts.push(computed.points + ' 个点')
    if (computed.seriesName) parts.push('序列「' + computed.seriesName + '」')
    if (computed.fromIndex !== null && computed.fromIndex !== undefined) parts.push('计算序号 ' + (computed.fromIndex + 1))
    const log = logAxisLabel(chart.log)
    if (log) parts.push('log=' + log)
    return parts.join('，')
  }
  if (chart.x) parts.push('x=' + chart.x)
  if (Array.isArray(chart.y)) parts.push('y=' + chart.y.join('+'))
  else if (chart.y) parts.push('y=' + chart.y)
  if (chart.groupBy) parts.push('groupBy=' + chart.groupBy)
  if (chart.seriesBy) parts.push('seriesBy=' + chart.seriesBy)
  if (chart.agg) parts.push('agg=' + chart.agg)
  if (chart.err) parts.push('err=' + chart.err)
  if (chart.sort) parts.push('sort=' + chart.sort)
  const log = logAxisLabel(chart.log)
  if (log) parts.push('log=' + log)
  return parts.join('，')
}

/** 人读版报告。所有数字都来自已保存的真实计算结果，不重新推算，也不补写没算过的内容。 */
export function reportMarkdown(session, { exportedAt = new Date(), withImages = [], imageDir = '图表' } = {}) {
  const lines = []
  const title = session.title || session.fileName || '数据分析档案'
  lines.push('# ' + title)
  lines.push('')
  lines.push('> 本报告由「dsh 科研数据智能分析」导出。文中所有数值均来自宿主的真实计算，')
  lines.push('> 逐条执行记录见 `计算明细/queries.jsonl`，完整结构化结果见 `分析结果/analysis.json`，')
  lines.push('> 原始文件见 `原始数据/`，可据此复算。')
  lines.push('')
  lines.push('| 项目 | 内容 |')
  lines.push('|---|---|')
  lines.push('| 数据文件 | ' + String(session.fileName || '—') + ' |')
  lines.push('| 行列数 | ' + (session.rowCount ?? '—') + ' 行 × ' + (session.colCount ?? '—') + ' 列 |')
  lines.push('| 文件类型 | ' + String(session.kind || '—') + ' |')
  const enc = []
  if (session.encoding) enc.push('编码 ' + session.encoding)
  if (session.delimiter) enc.push('分隔符 ' + session.delimiter)
  if (session.activeSheet) enc.push('工作表 ' + session.activeSheet)
  if (enc.length) lines.push('| 解析参数 | ' + enc.join('，') + ' |')
  if (session.hash) lines.push('| 数据指纹 | sha256:' + String(session.hash).slice(0, 16) + '… |')
  const effortLabel = session.reasoningEffort
    ? (session.reasoningEffort === 'off' ? '关闭思考' : '思考档位 ' + session.reasoningEffort)
    : '模型默认档位'
  lines.push('| 分析模型 | ' + String(session.provider || '—') + ' / ' + String(session.model || '—') + '（' + effortLabel + '）|')
  lines.push('| 创建时间 | ' + String(session.createdAt || '—') + ' |')
  lines.push('| 最后更新 | ' + String(session.updatedAt || '—') + ' |')
  lines.push('| 导出时间 | ' + exportedAt.toISOString() + ' |')
  // 分析状态进报告：结果为什么「浅」、为什么没有结论，读者能自己看到原因，
  // 而不是拿到一份看起来完好、其实只跑了一轮的档案。
  const status = session.analysisStatus && typeof session.analysisStatus === 'object' ? session.analysisStatus : null
  if (status) {
    const bits = []
    if (Number.isFinite(Number(status.rounds))) bits.push('模型调用 ' + status.rounds + ' 轮')
    if (Number.isFinite(Number(status.queryCount))) bits.push('真实计算 ' + status.queryCount + ' 次')
    if (status.finishKind) bits.push('结束原因 ' + String(status.finishKind))
    if (status.outputTruncated) bits.push('**输出被长度上限截断**')
    if (status.usedFallback) bits.push('**本份结果未经模型分析（' + String(status.fallbackReason || '模型未给出可用结果') + '）**')
    if (bits.length) lines.push('| 分析状态 | ' + bits.join('；') + ' |')
  }
  if (Array.isArray(session.columnTypes) === false && session.columnTypes) {
    const entries = Object.entries(session.columnTypes)
    if (entries.length) lines.push('| 列类型覆盖 | ' + entries.map(([k, v]) => k + '→' + v).join('，') + ' |')
  }
  lines.push('')
  if (session.question) {
    lines.push('## 研究问题')
    lines.push('')
    lines.push(session.question)
    lines.push('')
  }

  const summary = profileSummary(session)
  if (summary.length) {
    lines.push('## 数据概况')
    lines.push('')
    lines.push(...summary)
    lines.push('')
  }

  const steps = Array.isArray(session.steps) ? session.steps : []
  // 档案里步骤的内部 id 是 p1/p2…，报告正文用「步骤 N」指代，读者才能和下面的
  // ### 1. 小节对上；模型正文里若残留 P1 这类写法，也一并换成步骤号。
  const stepNoById = new Map()
  steps.forEach((step, i) => { if (step && step.id) stepNoById.set(String(step.id).toLowerCase(), i + 1) })
  const humanizeStepRefs = (text) => String(text == null ? '' : text).replace(/\b[pP](\d{1,2})\b/g, (whole, num) => {
    const no = stepNoById.get('p' + num)
    return no === undefined ? whole : '步骤 ' + no
  })

  const conclusions = Array.isArray(session.conclusions) ? session.conclusions : []
  if (conclusions.length) {
    lines.push('## 结论')
    lines.push('')
    conclusions.forEach((c, i) => {
      lines.push((i + 1) + '. ' + humanizeStepRefs(c.text))
      const basedOn = Array.isArray(c.basedOn) ? c.basedOn : (c.basedOn ? [c.basedOn] : [])
      if (basedOn.length) {
        lines.push('   依据：' + basedOn.map(id => {
          const key = String(id)
          const no = stepNoById.get(key.toLowerCase())
          if (no === undefined) return key
          const step = steps[no - 1] || {}
          return '步骤 ' + no + (step.title ? '「' + step.title + '」' : '')
        }).join('，'))
      }
      if (Array.isArray(c.numbersCited) && c.numbersCited.length) lines.push('   引用数值：' + c.numbersCited.join('，'))
    })
    lines.push('')
  } else {
    // 空的「结论」不能什么都不写：读者会以为报告本来就该长这样。
    lines.push('## 结论')
    lines.push('')
    lines.push('本次没有得出任何结论。' + (status && status.usedFallback
      ? '原因：' + String(status.fallbackReason || '模型没有给出可用结果') + '。'
      : '原因：模型这一轮没有给出 conclusions。'))
    lines.push('可在插件里点「继续分析」重试，或换一个模型/降低思考档位再试。')
    lines.push('')
  }

  if (steps.length) {
    lines.push('## 分析步骤')
    lines.push('')
    steps.forEach((step, i) => {
      lines.push('### ' + (i + 1) + '. ' + humanizeStepRefs(step.title || '步骤'))
      lines.push('')
      if (step.method) lines.push('- 方法：' + humanizeStepRefs(step.method))
      if (step.rationale) lines.push('- 理由：' + humanizeStepRefs(step.rationale))
      if (step.resultSummary) lines.push('- 结果：' + humanizeStepRefs(step.resultSummary))
      if (step.executed === false) lines.push('- 说明：该步骤没有绑定已执行的计算，界面标注为「未执行计算」')
      const evidence = Array.isArray(step.evidenceLines) ? step.evidenceLines : []
      if (evidence.length) {
        lines.push('- 本轮计算：')
        for (const line of evidence) lines.push('  - ' + String(line))
      }
      lines.push('')
    })
  }

  // 自定义计算单列一节：这些数字由 AI 自己写脚本算出，和宿主固定实现的标准统计
  // 不是一回事。混进「分析步骤」里读者分不清哪些数字有统一口径，所以单独成节。
  const runs = customRuns(session)
  if (runs.length) {
    lines.push('## 自定义计算')
    lines.push('')
    lines.push('下面 ' + runs.length + ' 段脚本由分析时的 AI 自己写、宿主在隔离环境里执行，用来回答标准统计覆盖不了的问题'
      + '（典型是按时间段切片、逐时段趋势、断档与采样间隔）。它们与前面的标准统计分开列：'
      + '脚本怎么算是 AI 定的，标准统计怎么算是宿主定的。每段的脚本原文都在本节和 `脚本/` 目录里，可逐行复核。')
    lines.push('')
    runs.forEach((run, i) => {
      lines.push('### ' + (i + 1) + '. ' + (run.purpose || '未命名用途'))
      lines.push('')
      lines.push('| 项目 | 内容 |')
      lines.push('|---|---|')
      lines.push('| 参与行数 | ' + (run.rowsUsed ?? '—') + ' / ' + (run.ofRows ?? '—') + ' |')
      lines.push('| 执行耗时 | ' + (run.ms ?? 0) + ' ms |')
      if (run.where) lines.push('| 数据范围 | 已按条件过滤的子集 |')
      const checks = Array.isArray(run.checks) ? run.checks : []
      lines.push('| 交叉复核 | ' + (checks.length ? checks.filter(c => c.ok).length + '/' + checks.length + ' 与宿主标准算法一致' : '脚本未声明需要复核的数值') + ' |')
      lines.push('')
      if (checks.length) {
        lines.push('交叉复核明细（脚本算的数 vs 宿主用标准算法重算的数）：')
        lines.push('')
        lines.push('| 复核项 | 脚本 | 标准算法 | 结论 |')
        lines.push('|---|---|---|---|')
        for (const c of checks) {
          const verdict = c.ok ? '一致' : (c.note || '不一致')
          lines.push('| ' + mdCell(c.label) + ' | ' + mdCell(c.expected) + ' | ' + mdCell(c.got === null || c.got === undefined ? '—' : c.got) + ' | ' + mdCell(verdict) + ' |')
        }
        lines.push('')
      }
      if (Array.isArray(run.scalars) && run.scalars.length) {
        lines.push('脚本给出的数值：')
        lines.push('')
        lines.push('| 名称 | 值 |')
        lines.push('|---|---|')
        for (const s of run.scalars) lines.push('| ' + mdCell(s.label) + ' | ' + mdCell(s.value) + ' |')
        lines.push('')
      }
      for (const table of (Array.isArray(run.tables) ? run.tables : [])) {
        lines.push('**' + (table.title || '表') + '**')
        lines.push('')
        lines.push('| ' + table.columns.map(mdCell).join(' | ') + ' |')
        lines.push('|' + table.columns.map(() => '---').join('|') + '|')
        const shown = table.rows.slice(0, 20)
        for (const row of shown) lines.push('| ' + row.map(mdCell).join(' | ') + ' |')
        lines.push('')
        if (table.rows.length > shown.length) {
          lines.push('（只列前 ' + shown.length + ' 行，共 ' + table.rows.length + ' 行；完整内容见 `分析结果/analysis.json`）')
          lines.push('')
        }
      }
      for (const s of (Array.isArray(run.series) ? run.series : [])) {
        const pts = Array.isArray(s.points) ? s.points : []
        const first = pts[0]
        const last = pts[pts.length - 1]
        lines.push('- 序列「' + s.name + '」：' + pts.length + ' 个点'
          + (s.xLabel ? '，横轴 ' + s.xLabel : '')
          + (s.yLabel ? '，纵轴 ' + s.yLabel : '')
          + (first && last ? '，从 ' + mdCell(first.x) + '（' + first.y + '）到 ' + mdCell(last.x) + '（' + last.y + '）' : '')
          + (s.truncated ? '（档案里只存了前 200 点，图表用的是完整序列）' : ''))
      }
      if (Array.isArray(run.series) && run.series.length) lines.push('')
      if (Array.isArray(run.notes) && run.notes.length) {
        lines.push('- 脚本附注：' + run.notes.join('；'))
        lines.push('')
      }
      if (run.code) {
        lines.push('脚本原文：')
        lines.push('')
        lines.push('```javascript')
        lines.push(String(run.code).replace(/```/g, '` ` `'))
        lines.push('```')
        lines.push('')
      }
    })
  }

  const charts = Array.isArray(session.charts) ? session.charts : []
  if (charts.length) {
    lines.push('## 图表')
    lines.push('')
    charts.forEach((chart, i) => {
      const image = withImages.find(item => item.id === chart.id)
      lines.push('### ' + (i + 1) + '. ' + String(chart.title || chart.type || '图表'))
      lines.push('')
      lines.push('- 规格：' + chartSpecLine(chart))
      lines.push('- 版本：v' + String(chart.version ?? 1))
      if (chart.note) lines.push('- 备注：' + chart.note)
      if (Array.isArray(chart.warnings) && chart.warnings.length) {
        lines.push('- 降级告知：')
        for (const w of chart.warnings) lines.push('  - ' + String(w))
      }
      if (image) lines.push('- 图片：`' + imageDir + '/' + image.file + '`')
      lines.push('')
    })
  } else {
    lines.push('## 图表')
    lines.push('')
    lines.push('本次没有生成图表。可在插件里点「继续分析」重试，或用对话让它补一张（例如「画各合成温度随时间的折线」）。')
    lines.push('')
  }

  const chat = Array.isArray(session.chat) ? session.chat : []
  if (chat.length) {
    lines.push('## 对话记录')
    lines.push('')
    for (const msg of chat) {
      const who = msg.role === 'user' ? '用户' : '助手'
      lines.push('**' + who + '**' + (msg.createdAt ? '（' + String(msg.createdAt) + '）' : ''))
      lines.push('')
      lines.push(String(msg.content || '').trim() ? humanizeStepRefs(msg.content) : '（空）')
      lines.push('')
      const queries = Array.isArray(msg.queries) ? msg.queries : []
      if (queries.length) {
        lines.push('本轮计算：')
        for (const item of queries) {
          lines.push('- ' + describeTrace(item))
        }
        lines.push('')
      }
    }
  }

  lines.push('---')
  lines.push('')
  lines.push('导出工具：dsh 科研数据智能分析 v' + pluginVersion)
  lines.push('')
  return lines.join('\n')
}

function describeTrace(item) {
  const query = (item && item.query) || {}
  const label = String(query.op || '计算')
  const parts = []
  if (query.op === 'custom') {
    if (query.purpose) parts.push('用途=' + query.purpose)
  } else {
    if (query.x) parts.push('x=' + (Array.isArray(query.x) ? query.x.join('+') : query.x))
    if (query.y) parts.push('y=' + (Array.isArray(query.y) ? query.y.join('+') : query.y))
    if (query.by) parts.push('by=' + query.by)
    if (query.value) parts.push('value=' + query.value)
    if (query.kind) parts.push('kind=' + query.kind)
    if (query.fn) parts.push('fn=' + query.fn)
    if (query.controls) parts.push('controls=' + (Array.isArray(query.controls) ? query.controls.join('+') : query.controls))
    if (query.robust) parts.push('robust=' + query.robust)
  }
  const head = (query.op === 'custom' ? '自定义计算' : label) + (parts.length ? '（' + parts.join('，') + '）' : '')
  if (item && item.error) return head + ' → 失败：' + String(item.error)
  const result = item && item.result
  if (!result) return head + ' → 无结果'
  if (result.op === 'custom') {
    const checks = Array.isArray(result.checks) ? result.checks : []
    const ok = checks.filter(c => c.ok).length
    return head + ' → ' + (result.rowsUsed ?? '?') + ' 行，'
      + ((result.tables || []).length) + ' 张表 / ' + ((result.series || []).length) + ' 条序列'
      + (checks.length ? '，交叉复核 ' + ok + '/' + checks.length : '')
  }
  const bits = []
  if (result.r !== undefined && result.r !== null) bits.push('r=' + fmt(result.r))
  if (result.p !== undefined && result.p !== null) bits.push('p=' + fmt(result.p))
  if (result.n !== undefined && result.n !== null) bits.push('n=' + result.n)
  if (result.r2 !== undefined) bits.push('R²=' + fmt(result.r2, 3))
  if (result.mcfaddenR2 !== undefined) bits.push('伪R²=' + fmt(result.mcfaddenR2, 3))
  if (result.auc !== undefined && result.auc !== null) bits.push('AUC=' + fmt(result.auc, 3))
  if (result.totalGroups !== undefined) bits.push(result.totalGroups + ' 组')
  return head + ' → ' + (bits.length ? bits.join('，') : '已执行')
}

/** 一次分析里所有由脚本算出的结果，按执行顺序。 */
function customRuns(session) {
  const chat = Array.isArray(session.chat) ? session.chat : []
  const runs = []
  for (const msg of chat) {
    for (const item of (Array.isArray(msg.queries) ? msg.queries : [])) {
      const r = item && item.result
      if (!r || r.op !== 'custom') continue
      runs.push({ ...r, index: item.index, messageId: msg.id || null, createdAt: msg.createdAt || null })
    }
  }
  return runs
}

function mdCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function queriesJsonl(session) {
  const chat = Array.isArray(session.chat) ? session.chat : []
  const lines = []
  for (const msg of chat) {
    const queries = Array.isArray(msg.queries) ? msg.queries : []
    for (const item of queries) {
      lines.push(JSON.stringify({
        sessionId: session.id,
        messageId: msg.id || null,
        role: msg.role || null,
        createdAt: msg.createdAt || null,
        index: item.index ?? null,
        query: item.query ?? null,
        ok: !item.error,
        result: item.error ? null : (item.result ?? null),
        error: item.error || null,
      }))
    }
  }
  return lines.join('\n') + (lines.length ? '\n' : '')
}

function bundleReadme(session, { exportedAt, includedImages = 0, options }) {
  const lines = []
  lines.push('# ' + (session.title || session.fileName || '数据分析档案') + ' · 导出说明')
  lines.push('')
  lines.push('导出时间：' + exportedAt.toISOString() + '　导出工具：dsh 科研数据智能分析 v' + pluginVersion)
  lines.push('')
  lines.push('## 包内结构')
  lines.push('')
  lines.push('| 路径 | 内容 |')
  lines.push('|---|---|')
  if (options.raw) lines.push('| `原始数据/` | 分析所用的原始文件，未做任何改动 |')
  lines.push('| `数据说明/meta.json` | 解析参数、列名与列类型覆盖、行列数、模型、数据指纹 |')
  lines.push('| `数据说明/columns.csv` | 每列的类型、缺失与数值统计，可直接用表格软件打开 |')
  lines.push('| `分析结果/report.md` | 人读版报告：数据概况、结论、步骤、图表清单、对话记录 |')
  lines.push('| `分析结果/analysis.json` | 完整结构化结果（steps / charts / conclusions / chat 原样） |')
  if (options.queries) lines.push('| `计算明细/queries.jsonl` | 每一次真实计算的查询与结果，一行一条 |')
  if (options.scripts) lines.push('| `脚本/` | 自定义计算的脚本原文（含用途、行数、复核结论的注释头），可直接复跑 |')
  if (options.scripts) lines.push('| `计算明细/custom.jsonl` | 每段自定义计算的用途、规模、标量、交叉复核与附注 |')
  if (options.chartImages) lines.push('| `图表/` | 当前视图下各图表的 PNG（' + includedImages + ' 张） |')
  if (options.diagnostics) lines.push('| `优化诊断/` | 运行记录：提示词全文、模型每轮往返原文、时间线、事件、环境与基线。**给排查问题用，读结论不需要打开** |')
  lines.push('')
  lines.push('## 怎么核对')
  lines.push('')
  lines.push('1. 用 `原始数据/` 里的文件和 `数据说明/meta.json` 记录的编码 / 分隔符 / 工作表打开数据；')
  lines.push('2. 按 `计算明细/queries.jsonl` 里的 `query` 逐条重跑，`result` 就是当时宿主算出的数字；')
  lines.push('3. 报告里出现的每个数值都应能在 `queries.jsonl` 或 `analysis.json` 里找到对应计算；')
  lines.push('4. 标注「未执行计算」的步骤没有绑定计算，它是对方法的说明，不是统计结论。')
  lines.push('5. `脚本/` 里的脚本由分析时的 AI 编写、宿主执行，和标准统计分开：报告里「自定义计算」一节逐段给出脚本、'
    + '参与行数与交叉复核结论。复核项为「一致」表示脚本算的数与宿主标准算法吻合；不一致会写在该段与脚本注释头里，'
    + '这类数字不要当结论依据。')
  lines.push('')
  lines.push('## 口径提示')
  lines.push('')
  lines.push('- 相关分析给的是未校正的 p 值；`posthoc` 的 p 已做多重比较校正，两者不可混用。')
  lines.push('- 回归用 `robust: hc1/hc3` 时，标准误是稳健口径，F 与 R² 仍是经典口径。')
  lines.push('- Logistic 的因变量必须是 0/1；分离或未收敛会在 charts / steps 的 notes 里写明。')
  lines.push('- 派生列（`derive`）只在当时那次请求内有效，原始数据里没有这些列。')
  if (options.diagnostics) {
    lines.push('- `优化诊断/` 是给插件开发者排查用的：里面有模型当时的提示词与原始输出。'
      + '想反馈「分析得不对」这类问题，把它一起给开发者最有用；只是读结论的话整目录可以忽略。')
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * 组装导出包。chartImages 由前端提供（宿主侧没有渲染器，无法自己出图），
 * 每个元素 { id, title, dataUrl }；没有渲染过的档案（例如在档案库里直接导出）就不带图。
 */
/**
 * 「优化诊断/」目录：给改这个插件的人看，不给读结论的人看。
 *
 * 它回答的是四类只有开发者才关心、但每次优化都必须回答的问题：
 *   模型当时看到了什么 → 提示词/ 与 模型往返/ 里的 userText
 *   模型实际吐了什么   → 模型往返/ 里的输出原文与解析结果
 *   时间花在哪         → 时间线.jsonl（每轮 LLM、每条计算、解析、落盘）
 *   换台机器还复现吗   → 环境.json（版本、平台、解析参数、类型判定依据）
 *
 * 单独一个目录、单独前缀，是为了让「数据 / 报告 / 图表」保持干净：
 * 用户要的东西一眼能找到，诊断材料沉在底下，不看也完全不影响。
 */
const DIAG_TOTAL_BUDGET = 8 * 1024 * 1024
const DIAG_FILE_BUDGET = 2 * 1024 * 1024

function diagnosticsReadme(runCount) {
  return [
    '# 优化诊断材料',
    '',
    '这个目录不是给读报告的人准备的，是给改这个插件的人准备的。看结论、看图表、核对数字，都不需要打开它。',
    '',
    '本次共 ' + runCount + ' 次运行记录（一次分析或一次追问算一次）。建议的排查顺序：',
    '',
    '1. **`基线.json`** — 一次运行的量化画像：几轮、几次计算、几步有证据、几张图、耗时多少、有没有走兜底。把两份导出包的基线并排看，就知道一次改动到底影响了什么。',
    '2. **`提示词/`** — 模型当时读到的系统提示全文。模型「分析得很浅」「不做时间趋势」这类问题，第一嫌疑永远在这里：能力描述有没有遮蔽、否定清单读起来像不像「该有的都有了」。',
    '3. **`模型往返/`** — 每轮实际发出去的参数（模型、思考档位、token 上限、预算剩余）与模型回来的**原始文本**，以及解析成了什么。输出被截断、JSON 坏掉、只发了一堆查询却没有结论，都要靠这里的原文定位。',
    '4. **`时间线.jsonl`** — 慢在哪一步：模型思考、逐条计算、还是解析。',
    '5. **`事件.jsonl`** — 降级、兜底、截断、停止、限额这些「没走正常路径」的时刻。',
    '6. **`环境.json`** — 插件与前端构建版本、Node 与平台、解析参数、编码判定过程、每列类型判定的依据。报上来的现象在这里对不上版本时，后面的都不用猜。',
    '7. **`原始记录/`** — 上面这些文件的原始来源（一次运行一个 json）。要写脚本批量对比时直接读它，不要把上面给「人读」的文件当数据源。',
    '',
    '约定：所有绝对路径都已替换成 `<HOME>`；文本超长会截断并留下「原始长度」标记，不会静默丢内容。',
    '',
  ].join('\n')
}

function diagnosticsManifest({ session, runs, exportedAt, truncatedFiles }) {
  return {
    schema: 1,
    generatedAt: exportedAt.toISOString(),
    pluginVersion,
    sessionId: session.id,
    title: session.title || null,
    purpose: '给插件开发者排查与对比用的运行记录；阅读分析结论不需要本目录。',
    runs: runs.map((run) => ({
      file: run.name,
      kind: run.data?.kind || null,
      createdAt: run.data?.createdAt || null,
      model: run.data?.model || null,
      rounds: Array.isArray(run.data?.rounds) ? run.data.rounds.length : null,
      queries: run.data?.baseline?.queries ?? null,
      customRuns: run.data?.baseline?.customRuns ?? null,
      finishKind: run.data?.outcome?.finishKind ?? null,
      usedFallback: Boolean(run.data?.outcome?.usedFallback),
      elapsedMs: run.data?.baseline?.elapsedMs ?? null,
    })),
    truncatedFiles,
  }
}

function diagnosticsEnvironment(runs) {
  // 取最近一次带环境快照的运行：同一份档案多次重跑时，环境基本一致，
  // 但版本有可能在两次之间变了（换构建、换 dsh），所以带上时间戳说清取自哪一次。
  const withEnv = runs.filter(run => run.data && run.data.environment)
  if (!withEnv.length) {
    return { note: '这份档案没有环境快照（可能是在诊断记录功能上线前生成的）。', runs: runs.length }
  }
  const latest = withEnv[withEnv.length - 1]
  return {
    sourceRun: latest.name,
    recordedAt: latest.data.createdAt || null,
    runtime: latest.data.runtime || null,
    model: latest.data.model || null,
    budgets: latest.data.budgets || null,
    environment: latest.data.environment || null,
  }
}

function diagnosticsBaseline(runs) {
  const list = runs
    .map(run => ({ run: run.name, ...(run.data?.baseline || {}) }))
    .filter(item => item.run)
  return {
    note: '一次运行一行。多份导出包的基线可以并排对比：同一个数据集、同一个模型，改完提示词再跑一次，看哪些指标动了。',
    runs: list,
  }
}

function roundTripFiles(runs, push) {
  let seq = 0
  for (const run of runs) {
    const kind = run.data?.kind || 'run'
    const rounds = Array.isArray(run.data?.rounds) ? run.data.rounds : []
    rounds.forEach((round, i) => {
      seq += 1
      const no = String(seq).padStart(2, '0')
      const tag = kind === 'chat' ? '追问' : '分析'
      const base = no + '-' + tag + '-第' + (i + 1) + '轮'
      push('模型往返/' + base + '-请求.json', {
        run: run.name,
        role: round.role,
        model: round.model,
        reasoningEffort: round.reasoningEffort,
        maxTokens: round.maxTokens,
        budget: round.budget,
        startedAt: round.startedAt,
        ms: round.ms,
        finishKind: round.finishKind,
        error: round.error,
        // 系统提示原文另存一份在 提示词/，这里只记长度，避免同一段长文本重复占体积
        systemChars: round.system?.chars ?? null,
        userText: round.userText,
      })
      push('模型往返/' + base + '-解析.json', round.parse || { note: '没有解析记录' })
      if (round.output && round.output.text) {
        push('模型往返/' + base + '-输出.txt', round.output.text)
      }
    })
  }
}

function promptFiles(runs, push) {
  let seq = 0
  for (const run of runs) {
    const kind = run.data?.kind || 'run'
    const tag = kind === 'chat' ? '追问' : '分析'
    seq += 1
    const no = String(seq).padStart(2, '0')
    const created = run.data?.createdAt ? '@' + run.data.createdAt : ''
    for (const [role, label] of [['first', '首轮'], ['next', '续轮'], ['final', '收尾']]) {
      const prompt = run.data?.prompts?.[role]
      if (!prompt || !prompt.text) continue
      push('提示词/' + no + '-' + tag + '-' + label + '-系统提示.md',
        '<!-- ' + run.name + ' ' + created + ' · ' + (prompt.chars ?? 0) + ' 字符'
        + (prompt.truncated ? '（已截断）' : '') + ' -->\n\n' + prompt.text)
    }
  }
}

function flattenTrace(runs, key, emptyNote) {
  const lines = []
  for (const run of runs) {
    const list = Array.isArray(run.data?.[key]) ? run.data[key] : []
    for (const item of list) lines.push(JSON.stringify({ run: run.name, kind: run.data?.kind || null, ...item }))
  }
  if (!lines.length) {
    // 空文件会让人以为「漏导了」。写一行显式说明，结构稳定，也说明这次确实没出事。
    return JSON.stringify({ note: emptyNote }) + '\n'
  }
  return lines.join('\n') + '\n'
}

function optimizationFiles(session, runs, { exportedAt, root }) {
  const files = []
  const truncatedFiles = []
  let used = 0
  const push = (rel, data) => {
    const raw = typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n'
    let text = raw
    let clipped = false
    if (text.length > DIAG_FILE_BUDGET) {
      text = text.slice(0, DIAG_FILE_BUDGET) + '\n…（超长已截断，原始长度 ' + raw.length + ' 字符）\n'
      clipped = true
    }
    if (used + text.length > DIAG_TOTAL_BUDGET) {
      truncatedFiles.push({ path: rel, reason: '超出「优化诊断」总体积上限，未写入', chars: raw.length })
      return
    }
    used += text.length
    const entry = { path: root + '/优化诊断/' + rel, data: text }
    files.push(entry)
    if (clipped) truncatedFiles.push({ path: rel, reason: '单文件超长已截断', chars: raw.length })
  }

  push('README.md', diagnosticsReadme(runs.length))
  push('环境.json', diagnosticsEnvironment(runs))
  push('基线.json', diagnosticsBaseline(runs))
  promptFiles(runs, push)
  roundTripFiles(runs, push)
  const timeline = flattenTrace(runs, 'timeline', '没有记录到耗时明细')
  if (timeline) push('时间线.jsonl', timeline)
  const events = flattenTrace(runs, 'events', '本次运行没有记录到异常事件（没有兜底、截断、限额或计算失败）')
  if (events) push('事件.jsonl', events)
  for (const run of runs) {
    if (!run.data) continue
    push('原始记录/' + run.name, slimTraceForArchive(run.data))
  }

  // manifest 必须最后写：它要汇报「哪些文件被截断 / 没写进去」，这份清单只有等全部文件
  // 处理完才完整。第一版放在最前面，于是 truncatedFiles 永远是空的——报告自己的输出还没产生。
  push('manifest.json', diagnosticsManifest({ session, runs, exportedAt, truncatedFiles }))
  const manifestAt = files.findIndex(file => file.path.endsWith('/manifest.json'))
  if (manifestAt > 1) {
    const [manifest] = files.splice(manifestAt, 1)
    files.splice(1, 0, manifest)
  }
  return { files, truncatedFiles }
}

/**
 * 原始记录落盘前先「瘦身」：长文本（系统提示、每轮注入内容、模型输出）已经分别躺在
 * 提示词/ 与 模型往返/ 里，再往原始记录里抄一份就是同一份内容占两倍体积。
 * 这里只保留结构字段（角色、预算、耗时、解析结果、事件、时间线、环境、基线），
 * 长文本换成「有多少字、去哪看」。脚本化对比读它，人读细节看那两个目录。
 */
function slimTraceForArchive(data) {
  if (!data || typeof data !== 'object') return data
  const slimText = (value, see) => (value && typeof value === 'object'
    ? { chars: value.chars ?? null, truncated: Boolean(value.truncated), see }
    : value)
  return {
    ...data,
    prompts: data.prompts
      ? Object.fromEntries(Object.entries(data.prompts).map(([key, value]) => [key, slimText(value, '提示词/')]))
      : data.prompts,
    rounds: Array.isArray(data.rounds)
      ? data.rounds.map(round => ({
        ...round,
        system: slimText(round.system, '提示词/'),
        userText: slimText(round.userText, '模型往返/（-请求.json）'),
        output: slimText(round.output, '模型往返/（-输出.txt）'),
      }))
      : data.rounds,
  }
}

export function buildBundle(session, {
  options = {},
  chartImages = [],
  exportedAt = new Date(),
  traces = [],
} = {}) {
  const opts = {
    raw: options.raw !== false,
    columns: options.columns !== false,
    report: options.report !== false,
    queries: options.queries !== false,
    chartImages: options.chartImages === true,
    scripts: options.scripts !== false,
    // 诊断材料默认带上：它正是「持续优化」要的东西，用户不勾才不带
    diagnostics: options.diagnostics !== false,
  }
  const root = safeName(session.title || session.fileName || '数据分析档案', '数据分析档案')
  const entries = []
  const images = []
  const skippedImages = []
  for (const [i, item] of chartImages.entries()) {
    const label = item?.title || item?.id || ('图表 ' + (i + 1))
    const dataUrl = String(item?.dataUrl || '')
    const comma = dataUrl.indexOf(',')
    if (comma < 0) {
      skippedImages.push(label + '（数据为空）')
      continue
    }
    // 只认真 PNG。历史上 SVG 渲染器返回的是 percent-encoded SVG data URL，
    // 按 base64 解码会得到一堆废字节，落进包里就是「打不开的 .png」——宁可跳过并说明。
    const isPng = dataUrl.startsWith('data:image/png;base64,')
    const base64 = dataUrl.slice(comma + 1)
    const buffer = isPng ? Buffer.from(base64, 'base64') : Buffer.alloc(0)
    const pngMagic = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    if (!pngMagic) {
      skippedImages.push(label + (isPng ? '（不是有效 PNG）' : '（不是 PNG，已跳过）'))
      continue
    }
    const no = String(i + 1).padStart(2, '0')
    const file = no + '-' + safeName(item?.title || item?.id || 'chart', 'chart', 60) + '.png'
    images.push({ id: item?.id || null, title: item?.title || '', file })
    entries.push({ path: root + '/图表/' + file, data: buffer })
  }

  if (opts.raw && Buffer.isBuffer(session.fileBytes) && session.fileBytes.length) {
    const sourceName = safeName(session.fileName || 'source.bin', 'source.bin', 120)
    entries.push({ path: root + '/原始数据/' + sourceName, data: session.fileBytes })
  }

  const meta = {
    id: session.id,
    title: session.title || null,
    fileName: session.fileName || null,
    kind: session.kind || null,
    encoding: session.encoding ?? null,
    delimiter: session.delimiter ?? null,
    activeSheet: session.activeSheet ?? null,
    sheetNames: session.sheetNames ?? null,
    columns: session.columns || [],
    columnTypes: session.columnTypes || null,
    rowCount: session.rowCount ?? null,
    colCount: session.colCount ?? null,
    question: session.question ?? null,
    provider: session.provider ?? null,
    model: session.model ?? null,
    // 记下这次分析用的思考档位：同一份数据、不同档位，结论可能不一样
    reasoningEffort: session.reasoningEffort ?? null,
    hash: session.hash || null,
    createdAt: session.createdAt || null,
    updatedAt: session.updatedAt || null,
    exportedAt: exportedAt.toISOString(),
    exporter: 'dsh 科研数据智能分析 v' + pluginVersion,
    counts: {
      steps: Array.isArray(session.steps) ? session.steps.length : 0,
      charts: Array.isArray(session.charts) ? session.charts.length : 0,
      conclusions: Array.isArray(session.conclusions) ? session.conclusions.length : 0,
      chatMessages: Array.isArray(session.chat) ? session.chat.length : 0,
      queries: (Array.isArray(session.chat) ? session.chat : [])
        .reduce((sum, m) => sum + (Array.isArray(m.queries) ? m.queries.length : 0), 0),
      customRuns: (Array.isArray(session.chat) ? session.chat : [])
        .reduce((sum, m) => sum
          + (Array.isArray(m.queries) ? m.queries.filter(q => q && q.result && q.result.op === 'custom').length : 0), 0),
    },
  }
  entries.push({ path: root + '/数据说明/meta.json', data: JSON.stringify(meta, null, 2) + '\n' })
  if (opts.columns) entries.push({ path: root + '/数据说明/columns.csv', data: columnsCsv(session) })
  if (opts.report) {
    entries.push({
      path: root + '/分析结果/report.md',
      data: reportMarkdown(session, { exportedAt, withImages: images }),
    })
  }
  entries.push({
    path: root + '/分析结果/analysis.json',
    data: JSON.stringify({
      title: session.title || null,
      question: session.question || null,
      steps: session.steps || [],
      charts: session.charts || [],
      chartVersions: session.chartVersions || {},
      conclusions: session.conclusions || [],
      chat: session.chat || [],
      columnTypes: session.columnTypes || {},
    }, null, 2) + '\n',
  })
  if (opts.queries) entries.push({ path: root + '/计算明细/queries.jsonl', data: queriesJsonl(session) })

  // 自定义计算的脚本单独落一个目录：报告里读着方便，要拿去复跑也直接能用。
  // 每段脚本前面加一行注释说明用途与复核情况，脱离报告也能看懂。
  const runs = customRuns(session)
  if (opts.scripts && runs.length) {
    runs.forEach((run, i) => {
      const no = String(i + 1).padStart(2, '0')
      const name = safeName(run.purpose || ('自定义计算' + (i + 1)), 'script', 50)
      const checks = Array.isArray(run.checks) ? run.checks : []
      const header = [
        '// 用途：' + (run.purpose || '（未说明）'),
        '// 参与行数：' + (run.rowsUsed ?? '—') + ' / ' + (run.ofRows ?? '—') + '，执行耗时 ' + (run.ms ?? 0) + ' ms',
        '// 交叉复核：' + (checks.length ? checks.filter(c => c.ok).length + '/' + checks.length + ' 与宿主标准算法一致' : '未声明复核项'),
        ...checks.filter(c => !c.ok).map(c => '// 不一致：' + c.label + ' 脚本 ' + c.expected + '，标准算法 ' + (c.got === null ? '—' : c.got)),
        '',
      ].join('\n')
      entries.push({ path: root + '/脚本/' + no + '-' + name + '.js', data: header + String(run.code || '') + '\n' })
    })
    entries.push({
      path: root + '/计算明细/custom.jsonl',
      data: runs.map((run, i) => JSON.stringify({
        sessionId: session.id,
        index: run.index ?? null,
        no: i + 1,
        purpose: run.purpose || null,
        rowsUsed: run.rowsUsed ?? null,
        ofRows: run.ofRows ?? null,
        ms: run.ms ?? null,
        scalars: run.scalars || [],
        tables: (run.tables || []).map(t => ({ title: t.title, columns: t.columns, rows: t.rows.length })),
        series: (run.series || []).map(s => ({ name: s.name, points: (s.points || []).length, xLabel: s.xLabel, yLabel: s.yLabel })),
        checks: run.checks || [],
        notes: run.notes || [],
        codeChars: String(run.code || '').length,
      })).join('\n') + '\n',
    })
  }

  entries.push({ path: root + '/README.md', data: bundleReadme(session, { exportedAt, includedImages: images.length, options: opts }) })

  // 诊断材料最后加：它体积最大、优先级最低，前面任何一步出问题，用户该拿到的都还在。
  let diagInfo = { files: [], truncatedFiles: [] }
  if (opts.diagnostics) {
    diagInfo = optimizationFiles(session, traces, { exportedAt, root })
    for (const file of diagInfo.files) entries.push(file)
  }

  const fileTitle = safeName(session.title || session.fileName || '数据分析', '数据分析', 60)
  const stamp = exportedAt.toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const fileName = fileTitle + '-导出-' + stamp + '.zip'
  // HTTP 头的 filename= 只能是 ASCII（ByteString），中文名走 filename*=UTF-8''；
  // 这里给出一个同样可读的 ASCII 兜底名，老解压工具/浏览器也不至于存成乱码。
  const asciiName = (fileTitle.replace(/[^\x20-\x7e]/g, '_').replace(/[^A-Za-z0-9._-]/g, '_').replace(/_{2,}/g, '_') || 'data-analysis')
    + '-export-' + stamp + '.zip'
  const bytes = zipBytes(entries)
  return {
    fileName,
    asciiName,
    bytes,
    entries: entries.map(e => ({ path: e.path, bytes: e.data.length })),
    images,
    // 被跳过的图要在响应头里回告，不能悄悄少几张
    skippedImages,
    options: opts,
    // 诊断材料的写入情况：被截断或因为总体积没写进去的，要在响应里说清楚
    diagnostics: {
      files: diagInfo.files.map(f => f.path.split('/').slice(-2).join('/')),
      truncated: diagInfo.truncatedFiles,
      runCount: Array.isArray(traces) ? traces.length : 0,
    },
  }
}