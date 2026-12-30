// 读取 CC Switch 和 Codex 的本地配置，得到检测请求要走的线路。只读，不修改任何文件。
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import type { Check, Route, Target, Upstream } from './protocol'

export type Endpoint = { baseUrl: string; token: string }

const home = homedir()
const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming')
const ccDir = join(home, '.cc-switch')
const dbPath = join(ccDir, 'cc-switch.db')
const codexConfigs = [
  join(appData, 'orca', 'codex-runtime-home', 'home', 'config.toml'),
  join(home, '.codex', 'config.toml')
]

function readText(file: string): string | null {
  try { return existsSync(file) ? readFileSync(file, 'utf8') : null } catch { return null }
}

function unquote(raw: string): string {
  const v = raw.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v
}

/** 解析 config.toml 里当前生效的 model_provider 段。 */
export function parseProvider(text: string): { name: string; baseUrl: string | null; token: string | null } | null {
  const lines = text.split(/\r?\n/)
  let provider: string | null = null
  for (const line of lines) {
    if (/^\s*\[/.test(line)) break
    const m = /^\s*model_provider\s*=\s*(.+?)\s*$/.exec(line)
    if (m) provider = unquote(m[1])
  }
  if (!provider) return null
  let inside = false
  let baseUrl: string | null = null
  let token: string | null = null
  for (const line of lines) {
    const head = /^\s*\[(.+)\]\s*$/.exec(line)
    if (head) { inside = head[1].trim() === 'model_providers.' + provider || head[1].trim() === 'model_providers."' + provider + '"'; continue }
    if (!inside) continue
    const kv = /^\s*([A-Za-z_]+)\s*=\s*(.+?)\s*$/.exec(line)
    if (!kv) continue
    if (kv[1] === 'base_url') baseUrl = unquote(kv[2])
    if (kv[1] === 'experimental_bearer_token') token = unquote(kv[2])
  }
  return { name: provider, baseUrl, token }
}

async function openDb() {
  if (!existsSync(dbPath)) return null
  try {
    const { DatabaseSync } = await import('node:sqlite')
    return new DatabaseSync(dbPath, { readOnly: true })
  } catch { return null }
}

async function providerNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const db = await openDb()
  if (!db) return names
  try {
    for (const row of db.prepare("select id, name from providers where app_type = 'codex'").all())
      names.set(String(row.id), String(row.name))
  } catch { /* 表结构变化时退回显示编号 */ } finally { db.close() }
  return names
}

function upstream(id: string, names: Map<string, string>): Upstream {
  return { id, name: names.get(id) ?? id.slice(0, 8) }
}

function isLocal(url: string): boolean {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname) } catch { return false }
}

async function reachable(baseUrl: string, token: string): Promise<boolean> {
  try {
    await fetch(baseUrl.replace(/\/+$/, '') + '/models', {
      headers: { authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(2500)
    })
    return true
  } catch { return false }
}

function liveCodex(): { mode?: string; proxy_route?: string; stack?: { enabled?: boolean; members?: unknown[] } } | null {
  const live = readText(join(ccDir, 'live-state.json'))
  if (!live) return null
  try { return JSON.parse(live)?.apps?.codex ?? null } catch { return null }
}

async function proxyAddress(): Promise<string | null> {
  const db = await openDb()
  if (!db) return null
  try {
    const row = db.prepare("select listen_address, listen_port from proxy_config where app_type = 'codex'").all()[0]
    if (!row || !row.listen_port) return null
    const addr = String(row.listen_address || '127.0.0.1').replace('0.0.0.0', '127.0.0.1')
    return 'http://' + addr + ':' + Number(row.listen_port) + '/v1'
  } catch { return null } finally { db.close() }
}

/** 本地代理段里的令牌（CC Switch 写入 Codex 配置的那一段）。 */
function localToken(): string | null {
  for (const file of codexConfigs) {
    const text = readText(file)
    if (!text) continue
    for (const name of [...text.matchAll(/^\s*\[model_providers\.("?)([^\]"]+)\1\]/gm)].map(m => m[2])) {
      const p = parseProvider('model_provider = "' + name + '"\n' + text)
      if (p?.baseUrl && isLocal(p.baseUrl) && p.token) return p.token
    }
  }
  return null
}

export async function readRoute(): Promise<{ route: Route; endpoint: Endpoint | null }> {
  const names = await providerNames()
  const providers = [...names.entries()].map(([id, name]) => ({ id, name }))
  const installed = existsSync(dbPath)
  const checks: Check[] = [{ label: 'CC Switch', ok: installed, detail: installed ? '已找到配置数据库' : '没有找到 ~/.cc-switch/cc-switch.db' }]
  const empty = { baseUrl: null, current: null, stack: [], failover: false, checks, providers }
  const codex = liveCodex()

  if (codex?.mode === 'proxy') {
    const current = codex.proxy_route ? upstream(String(codex.proxy_route), names) : null
    const stack = codex.stack?.enabled && Array.isArray(codex.stack.members)
      ? codex.stack.members.map(id => upstream(String(id), names)) : []
    const baseUrl = (await proxyAddress()) ?? 'http://127.0.0.1:15721/v1'
    const token = localToken()
    const endpoint = { baseUrl, token: token ?? 'cc-switch' }
    const host = new URL(baseUrl).host
    checks.push({ label: 'Codex 代理模式', ok: true, detail: '当前线路：' + (current?.name ?? '未识别') })
    checks.push({ label: '代理令牌', ok: !!token, detail: token ? '读取自 Codex 配置' : '没找到，使用默认令牌' })
    const alive = await reachable(baseUrl, endpoint.token)
    checks.push({ label: '本地代理', ok: alive, detail: alive ? host + ' 正常响应' : host + ' 没有响应' })
    const base = { baseUrl, current, stack, failover: stack.length > 1, checks, providers }
    if (!alive)
      return { route: { status: 'offline', message: 'CC Switch 本地代理没有响应（' + host + '）。请先打开 CC Switch 并启用 Codex 代理。', ...base }, endpoint }
    return { route: { status: 'ready', message: 'CC Switch 代理', ...base }, endpoint }
  }
  checks.push({ label: 'Codex 代理模式', ok: false, detail: codex ? 'CC Switch 没有为 Codex 开启代理' : '没有读到 live-state.json' })

  let parsed: ReturnType<typeof parseProvider> = null
  for (const file of codexConfigs) {
    const text = readText(file)
    if (text) { parsed = parseProvider(text); if (parsed) break }
  }
  if (!parsed || !parsed.baseUrl) {
    checks.push({ label: '自定义 API 线路', ok: false, detail: 'Codex 配置里没有 model_provider' })
    return { route: { status: 'unsupported', message: 'Codex 当前没有使用 CC Switch 代理或自定义 API 线路（可能是官方登录）。插件只能检测 API 线路。', ...empty }, endpoint: null }
  }
  const endpoint = { baseUrl: parsed.baseUrl, token: parsed.token ?? 'cc-switch' }
  let hostName = parsed.baseUrl
  try { hostName = new URL(parsed.baseUrl).host } catch { /* 原样显示 */ }
  checks.push({ label: '自定义 API 线路', ok: true, detail: parsed.name + ' · ' + hostName })
  const alive = await reachable(parsed.baseUrl, endpoint.token)
  checks.push({ label: '线路连通', ok: alive, detail: alive ? '正常响应' : '没有响应' })
  const base = { baseUrl: parsed.baseUrl, current: { id: 'direct:' + hostName, name: parsed.name + ' · ' + hostName }, stack: [], failover: false, checks, providers }
  if (!alive)
    return { route: { status: 'offline', message: '线路没有响应（' + hostName + '）。', ...base }, endpoint }
  return { route: { status: 'ready', message: '直连 ' + hostName, ...base }, endpoint }
}

/** 检测期间 CC Switch 记录到的上游。读不到日志时返回 null。 */
export async function observedUpstreams(model: string, fromSec: number, toSec: number): Promise<Upstream[] | null> {
  const db = await openDb()
  if (!db) return null
  try {
    const rows = db.prepare(
      "select provider_id, request_model, session_id from proxy_request_logs where app_type = 'codex' and created_at between ? and ?"
    ).all(fromSec - 2, toSec + 2)
    const bare = model.toLowerCase()
    const ids = new Set<string>()
    for (const row of rows) {
      const requested = String(row.request_model ?? '').toLowerCase().replace(/^.*\//, '')
      const session = String(row.session_id ?? '')
      if (requested === bare && !session.startsWith('codex_')) ids.add(String(row.provider_id))
    }
    if (!ids.size) return null
    const names = await providerNames()
    return [...ids].map(id => upstream(id, names))
  } catch { return null } finally { db.close() }
}

/** CC Switch 日志里出现过的 Codex 模型，去掉线路前缀。 */
export async function knownModels(): Promise<string[]> {
  const db = await openDb()
  if (!db) return []
  try {
    const rows = db.prepare(
      "select request_model, max(created_at) as t from proxy_request_logs where app_type = 'codex' group by request_model order by t desc limit 200"
    ).all()
    const seen = new Set<string>()
    for (const row of rows) {
      const name = String(row.request_model ?? '').replace(/^.*\//, '').trim()
      if (/^(gpt|o\d|codex)/i.test(name)) seen.add(name)
    }
    return [...seen].slice(0, 20)
  } catch { return [] } finally { db.close() }
}

export type TargetFull = Target & { endpoint: Endpoint | null }

/** CC Switch 里配置的每个 Codex 供应商，带各自的地址、密钥和模型列表。 */
export async function listTargets(): Promise<TargetFull[]> {
  const db = await openDb()
  if (!db) return []
  const out: TargetFull[] = []
  try {
    const rows = db.prepare("select id, name, settings_config, meta, is_current, sort_index, created_at from providers where app_type = 'codex' order by coalesce(sort_index, 999), created_at").all()
    for (const row of rows) {
      let cfg: { auth?: Record<string, unknown>; config?: string; modelCatalog?: { models?: { model?: string }[] } } = {}
      let meta: { apiFormat?: string } = {}
      try { cfg = JSON.parse(String(row.settings_config ?? '{}')) } catch { /* 忽略 */ }
      try { meta = JSON.parse(String(row.meta ?? '{}')) } catch { /* 忽略 */ }
      const parsed = cfg.config ? parseProvider(cfg.config) : null
      const token = typeof cfg.auth?.OPENAI_API_KEY === 'string' ? cfg.auth.OPENAI_API_KEY : parsed?.token ?? null
      const baseUrl = parsed?.baseUrl ?? null
      const models = [...new Set((cfg.modelCatalog?.models ?? []).map(m => String(m.model ?? '')).filter(Boolean))]
      const top = cfg.config ? /^\s*model\s*=\s*"([^"]+)"/m.exec(cfg.config)?.[1] : undefined
      if (top && !models.includes(top)) models.unshift(top)
      let hostName = ''
      try { hostName = baseUrl ? new URL(baseUrl).host : '' } catch { hostName = baseUrl ?? '' }
      const reason = !baseUrl ? '没有 API 地址（官方登录或未配置）' : !token ? '没有配置密钥' : null
      out.push({
        id: String(row.id), name: String(row.name), host: hostName, models,
        api: meta.apiFormat === 'openai_chat' ? 'chat_completions' : 'responses',
        usable: !reason, reason, current: Number(row.is_current) === 1,
        endpoint: baseUrl && token ? { baseUrl, token } : null
      })
    }
  } catch { /* 表结构变化时不提供 */ } finally { db.close() }
  return out
}
