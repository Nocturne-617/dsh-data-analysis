/**
 * Session store under $DSH_HOME/data-analysis
 */
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'

const ROOT = 'data-analysis'
const SESSIONS = 'sessions'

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

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function newId() {
  return randomUUID()
}

function sanitizeId(id) {
  const value = String(id || '').trim()
  if (!/^[a-zA-Z0-9._-]{8,128}$/.test(value)) throw new Error('invalid_session_id')
  return value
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
    fileName: session.fileName,
    hash: session.hash,
    kind: session.kind,
    encoding: session.encoding ?? null,
    delimiter: session.delimiter ?? null,
    activeSheet: session.activeSheet ?? null,
    sheetNames: session.sheetNames ?? null,
    columns: session.columns,
    rowCount: session.rowCount,
    colCount: session.colCount,
    provider: session.provider ?? null,
    model: session.model ?? null,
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
  if (session.rows) await writeJsonAtomic(join(dir, 'rows.json'), session.rows)
  if (session.fileBytes) await writeFile(join(dir, 'source.bin'), session.fileBytes, { mode: 0o600 })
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

