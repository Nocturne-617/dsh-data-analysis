/**
 * Session store under $DSH_HOME/data-analysis
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { MAX_TRACE_FILES } from './diagnostics.js'

const ROOT = 'data-analysis'
const SESSIONS = 'sessions'
const MAX_TITLE = 120

export function resolveDshHome(env = process.env) {
  const configured = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (configured) return configured
  return join(homedir(), '.dsh')
}

export function libraryRoot(env = process.env) {
  return join(resolveDshHome(env), ROOT)
}

export function sessionsRoot(env = process.env) {
  return join(libraryRoot(env), SESSIONS)
}

export function sessionDir(id, env = process.env) {
  return join(sessionsRoot(env), sanitizeId(id))
}

export function newId() {
  return randomUUID()
}

function sanitizeId(id) {
  const value = String(id || '').trim()
  if (!/^[a-zA-Z0-9._-]{8,128}$/.test(value)) throw new Error('invalid_session_id')
  return value
}

function normalizeTitle(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, MAX_TITLE) : null
}

// Stable default: derived from the file name and the session creation time, so that
// re-saving a session never renames it behind the user's back.
function defaultTitle(session) {
  const base = String(session.fileName || '未命名数据').replace(/\.[^.\\/]+$/, '')
  const date = new Date(session.createdAt || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  return base + ' · ' + date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

async function ensureDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 })
}

async function pathExists(path) {
  try { await access(path); return true } catch { return false }
}

async function writeJsonAtomic(path, value) {
  await ensureDir(dirname(path))
  const tmp = path + '.' + process.pid + '.' + Date.now() + '.tmp'
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  await rename(tmp, path)
}

export async function ensureLibrary(env = process.env) {
  const root = libraryRoot(env)
  await ensureDir(root)
  await ensureDir(sessionsRoot(env))
  return root
}

export async function saveSession(session, env = process.env) {
  await ensureLibrary(env)
  const id = sanitizeId(session.id)
  const dir = sessionDir(id, env)
  await ensureDir(dir)
  const meta = {
    id,
    title: normalizeTitle(session.title) || defaultTitle(session),
    fileName: session.fileName,
    hash: session.hash,
    kind: session.kind,
    encoding: session.encoding ?? null,
    delimiter: session.delimiter ?? null,
    delimiterRaw: session.delimiterRaw ?? null,
    activeSheet: session.activeSheet ?? null,
    sheetNames: session.sheetNames ?? null,
    columns: session.columns,
    // 用户/模型指定的列类型覆盖：只记显式声明过的，没声明的继续走自动判定
    columnTypes: session.columnTypes && Object.keys(session.columnTypes).length ? session.columnTypes : null,
    rowCount: session.rowCount,
    colCount: session.colCount,
    question: typeof session.question === 'string' ? session.question.slice(0, 2000) : null,
    provider: session.provider ?? null,
    model: session.model ?? null,
    // 思考档位（off 表示关闭思考；null 表示当初没选、用的是模型默认）
    reasoningEffort: session.reasoningEffort ?? null,
    chartCount: Array.isArray(session.charts) ? session.charts.length : (session.chartCount ?? null),
    conclusionCount: Array.isArray(session.conclusions) ? session.conclusions.length : (session.conclusionCount ?? null),
    // 本次分析的自述：跑了几轮、是否被截断、为什么走兜底。导出包里据此解释结果状态
    analysisStatus: session.analysisStatus ?? null,
    updatedAt: new Date().toISOString(),
    createdAt: session.createdAt || new Date().toISOString(),
  }
  await writeJsonAtomic(join(dir, 'meta.json'), meta)
  if (session.profile) await writeJsonAtomic(join(dir, 'profile.json'), session.profile)
  if (session.steps) await writeJsonAtomic(join(dir, 'steps.json'), session.steps)
  if (session.charts) await writeJsonAtomic(join(dir, 'charts.json'), session.charts)
  if (session.chartVersions) await writeJsonAtomic(join(dir, 'chart-versions.json'), session.chartVersions)
  if (session.conclusions) await writeJsonAtomic(join(dir, 'conclusions.json'), session.conclusions)
  if (session.chat) await writeJsonAtomic(join(dir, 'chat.json'), session.chat)
  if (session.fileBytes) await writeFile(join(dir, 'source.bin'), session.fileBytes, { mode: 0o600 })
  // Rows used to be persisted next to the source file, duplicating the dataset on disk.
  // Aggregation now re-parses source.bin on demand, so drop any legacy copy.
  if (!session.rows) {
    const legacyRows = join(dir, 'rows.json')
    if (await pathExists(legacyRows)) await rm(legacyRows, { force: true })
  }
  return meta
}

export async function loadSession(id, env = process.env) {
  const dir = sessionDir(id, env)
  if (!(await pathExists(join(dir, 'meta.json')))) return null
  const readJson = async (name, fallback = null) => {
    try { return JSON.parse(await readFile(join(dir, name), 'utf8')) } catch { return fallback }
  }
  const meta = await readJson('meta.json')
  let fileBytes = null
  try { fileBytes = await readFile(join(dir, 'source.bin')) } catch { /* ignore */ }
  return {
    ...meta,
    title: meta.title || defaultTitle(meta),
    profile: await readJson('profile.json'),
    steps: await readJson('steps.json', []),
    charts: await readJson('charts.json', []),
    chartVersions: await readJson('chart-versions.json', {}),
    conclusions: await readJson('conclusions.json', []),
    chat: await readJson('chat.json', []),
    rows: await readJson('rows.json', null),
    fileBytes,
  }
}

/**
 * Lightweight archive index: metadata only, newest first.
 * Unreadable or half-written session directories are skipped instead of failing the list.
 */
export async function listSessions(env = process.env) {
  const root = sessionsRoot(env)
  let names = []
  try { names = await readdir(root) } catch { return [] }
  const items = []
  for (const name of names) {
    const dir = join(root, name)
    try {
      const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
      if (!meta || !meta.id) continue
      let size = 0
      try { size = (await stat(join(dir, 'source.bin'))).size } catch { /* no source */ }
      items.push({
        id: meta.id,
        title: meta.title || defaultTitle(meta),
        fileName: meta.fileName || '',
        kind: meta.kind || '',
        rowCount: meta.rowCount ?? null,
        colCount: meta.colCount ?? null,
        question: meta.question || null,
        provider: meta.provider || null,
        model: meta.model || null,
        reasoningEffort: meta.reasoningEffort || null,
        createdAt: meta.createdAt || null,
        updatedAt: meta.updatedAt || null,
        chartCount: meta.chartCount ?? null,
        conclusionCount: meta.conclusionCount ?? null,
        sourceBytes: size,
        hasSource: size > 0,
      })
    } catch { continue }
  }
  items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  return items
}

/**
 * 只读图表：出图接口会被每张图各调一次，不能顺带把整份源数据（可能几十 MB）读进内存。
 * meta.json 不存在就当档案不存在。
 */
export async function readSessionCharts(id, env = process.env) {
  const dir = sessionDir(id, env)
  const readJson = async (name, fallback) => {
    try { return JSON.parse(await readFile(join(dir, name), 'utf8')) } catch { return fallback }
  }
  const meta = await readJson('meta.json', null)
  if (!meta) return null
  return {
    charts: await readJson('charts.json', []),
    chartVersions: await readJson('chart-versions.json', {}),
  }
}

export async function readSessionMeta(id, env = process.env) {
  try {
    return JSON.parse(await readFile(join(sessionDir(id, env), 'meta.json'), 'utf8'))
  } catch { return null }
}

export async function deleteSession(id, env = process.env) {
  const dir = sessionDir(sanitizeId(id), env)
  if (!(await pathExists(dir))) return false
  await rm(dir, { recursive: true, force: true })
  return true
}

export async function renameSession(id, title, env = process.env) {
  const dir = sessionDir(sanitizeId(id), env)
  const metaPath = join(dir, 'meta.json')
  if (!(await pathExists(metaPath))) return null
  const meta = JSON.parse(await readFile(metaPath, 'utf8'))
  const next = normalizeTitle(title)
  if (!next) throw new Error('empty_title')
  meta.title = next
  meta.updatedAt = new Date().toISOString()
  await writeJsonAtomic(metaPath, meta)
  return meta
}


/**
 * 优化诊断的 trace：一次运行一个文件，放在 `<档案>/trace/` 下。
 * 单独目录、单独命名（带时间戳），与档案本身的 json 分开——档案是给界面读的，
 * trace 是给改代码的人读的，两者生命周期不同：重跑分析会覆盖 steps/charts，
 * 但 trace 要一份份累积下来，才能对比「改之前」和「改之后」。
 */
function traceStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate())
    + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
}

export async function saveTrace(id, kind, data, env = process.env) {
  const dir = join(sessionDir(sanitizeId(id), env), 'trace')
  await ensureDir(dir)
  let name = String(kind || 'run') + '-' + traceStamp() + '.json'
  // 同一秒内跑了两次（重试/并发）：加后缀而不是互相覆盖，否则最该看的那次就没了
  let n = 1
  while (await pathExists(join(dir, name))) {
    name = String(kind || 'run') + '-' + traceStamp() + '-' + n + '.json'
    n += 1
    if (n > 99) break
  }
  await writeJsonAtomic(join(dir, name), data)
  await pruneTraces(dir)
  return name
}

async function pruneTraces(dir) {
  let names = []
  try { names = (await readdir(dir)).filter(name => name.endsWith('.json')) } catch { return }
  names.sort()
  while (names.length > MAX_TRACE_FILES) {
    const victim = names.shift()
    try { await rm(join(dir, victim), { force: true }) } catch { /* 删不掉就留着，不影响导出 */ }
  }
}

/**
 * 读出全部 trace，按文件名（即时间）升序。读不出来的单份直接跳过，
 * 不能让一份坏 trace 把整次导出拖垮。
 */
export async function loadTraces(id, env = process.env) {
  const dir = join(sessionDir(sanitizeId(id), env), 'trace')
  let names = []
  try { names = (await readdir(dir)).filter(name => name.endsWith('.json')) } catch { return [] }
  names.sort()
  const out = []
  for (const name of names) {
    try { out.push({ name, data: JSON.parse(await readFile(join(dir, name), 'utf8')) }) } catch { continue }
  }
  return out
}