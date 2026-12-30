// 面板与 Worker 之间的约定，两边共用。
export {}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh'
export type SampleState = 'complete' | 'truncated' | 'failed' | 'cancelled' | 'queued' | 'waiting' | 'streaming'
export type Verdict = 'match' | 'mismatch' | 'insufficient' | 'route_error' | 'cancelled'
export type Strength = 'high' | 'mid' | 'low'

export type Upstream = { id: string; name: string }
export type Route = {
  /** ready：可以检测；offline：代理未运行；unsupported：未使用 CC Switch 代理；error：读取失败 */
  status: 'ready' | 'offline' | 'unsupported' | 'error'
  message: string
  baseUrl: string | null
  current: Upstream | null
  stack: Upstream[]
  failover: boolean
  /** 环境检查，按顺序展示 */
  checks: Check[]
  /** CC Switch 里配置的全部 Codex 线路 */
  providers: Upstream[]
}
export type Check = { label: string; ok: boolean; detail: string }
export type Bank = { builtAt: string | null; sizeMb: number | null; fileAt: number | null; loaded: boolean; error: string | null }

export type SampleView = {
  state: SampleState
  count: number
  expected: number
  ms: number | null
  error: string | null
}
export type Job = {
  id: string
  startedAt: number
  model: string
  effort: Effort
  route: Upstream | null
  samples: SampleView[]
  /** 补齐时已有的有效样本数 */
  kept: number
}
export type Candidate = { model: string; name: string; score: number; probability: number | null }
export type RunRecord = {
  id: string
  at: number
  model: string
  effort: Effort
  route: Upstream | null
  verdict: Verdict
  top: string | null
  topName: string | null
  strength: Strength | null
  probability: number | null
  valid: number
  total: number
  candidates: Candidate[]
  targetRank: number | null
  /** 检测期间 CC Switch 记录到的上游；null 表示无法读取 */
  upstreams: Upstream[] | null
  reportedModels: string[]
  note: string | null
  bank: string | null
}
export type Prefs = { model: string; effort: Effort; target: string }
/** 可选的检测对象：'current' 表示走 CC Switch 当前线路，其余是供应商 id */
export type Target = { id: string; name: string; host: string; models: string[]; api: 'responses' | 'chat_completions'; usable: boolean; reason: string | null; current: boolean }
export type State = {
  route: Route
  job: Job | null
  records: RunRecord[]
  baselines: Record<string, string>
  prefs: Prefs
  models: string[]
  bank: Bank
  targets: Target[]
}

declare module 'orca' {
  interface PluginRequests {
    'fp.state': { output: State }
    'fp.route': { output: State }
    'fp.prefs': { input: Prefs; output: State }
    'fp.start': { input: { recordId?: string }; output: State }
    'fp.cancel': { output: State }
    'fp.baseline': { input: { recordId: string }; output: State }
    'fp.forget': { input: { recordId: string }; output: State }
    'fp.raw': { input: { recordId: string }; output: { texts: string[] } }
    'fp.export': { input: { recordId: string }; output: { path: string } }
  }
  interface PluginPanelEvents {
    'fp.changed': State
  }
}
