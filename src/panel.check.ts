import { defineCheck } from 'orca/testing'
import type { RunRecord, State } from './protocol'

const route: State['route'] = {
  status: 'ready', message: 'CC Switch 代理', baseUrl: 'http://127.0.0.1:15721/v1',
  current: { id: 'p1', name: '线路 A' }, stack: [], failover: false,
  checks: [
    { label: 'CC Switch', ok: true, detail: '已找到配置数据库' },
    { label: 'Codex 代理模式', ok: true, detail: '当前线路：线路 A' },
    { label: '本地代理', ok: true, detail: '127.0.0.1:15721 正常响应' }
  ],
  providers: [{ id: 'p1', name: '线路 A' }, { id: 'p2', name: '线路 B' }]
}
const rec: RunRecord = {
  id: '1', at: Date.now() - 3600e3, model: 'gpt-6.3-astra', effort: 'medium', route: route.current,
  verdict: 'match', top: 'gpt-6.3-astra', topName: 'GPT-6.3 Astra', strength: 'high', probability: 0.97,
  valid: 3, total: 3, candidates: [{ model: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', score: 1, probability: 0.97 }],
  targetRank: 1, upstreams: [{ id: 'p1', name: '线路 A' }], reportedModels: [], note: null, bank: '2026-12-27'
}
const base = (over: Partial<State>): State => ({
  route, job: null, records: [], baselines: {}, prefs: { model: 'gpt-6.3-astra', effort: 'medium', target: 'current' },
  models: ['gpt-6.3-astra'], bank: { builtAt: '2026-12-27T00:00:00Z', sizeMb: 12.5, fileAt: null, loaded: true, error: null },
  targets: [{ id: 'p2', name: '线路 B', host: 'x.example.com', models: ['gpt-6.3-astra'], api: 'responses', usable: true, reason: null, current: false }], ...over
})
const answer = (s: State) => ({ 'fp.route': s, 'fp.state': s })

export default defineCheck({
  fresh: {},
  ready: { requests: answer(base({})) },
  offline: { requests: answer(base({ route: { ...route, status: 'offline', message: 'CC Switch 本地代理没有响应（127.0.0.1:15721）。', checks: [...route.checks.slice(0, 2), { label: '本地代理', ok: false, detail: '127.0.0.1:15721 没有响应' }] } })) },
  direct: { requests: answer(base({ prefs: { model: 'gpt-6.3-astra', effort: 'medium', target: 'p2' } })) },
  history: { requests: answer(base({ records: [rec] })) },
  records: { persisted: { plugin: { tab: 'records' } }, requests: answer(base({ records: [rec, { ...rec, id: '4', at: Date.now() - 86400e3, route: { id: 'p2', name: '线路 B' }, verdict: 'mismatch', top: 'glm-5.4', topName: 'GLM-5.4', strength: 'mid' }, { ...rec, id: '5', verdict: 'route_error', top: null, topName: null, strength: null }], baselines: { 'gpt-6.3-astra|medium|p1': '1' } })) },
  recordsEmpty: { persisted: { plugin: { tab: 'records' } }, requests: answer(base({})) },
  mismatch: { requests: answer(base({ records: [{ ...rec, id: '2', verdict: 'mismatch', top: 'glm-5.4', topName: 'GLM-5.4', strength: 'mid', probability: 0.81, targetRank: 3,
    candidates: [{ model: 'glm-5.4', name: 'GLM-5.4', score: 1, probability: 0.81 }, { model: 'x', name: 'Kimi K3.1', score: 0.5, probability: 0.12 }, { model: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', score: 0.2, probability: 0.05 }] }, rec] })) },
  routeError: { requests: answer(base({ records: [{ ...rec, id: '3', verdict: 'route_error', top: null, topName: null, strength: null, probability: null, valid: 0, candidates: [], targetRank: null,
    note: 'HTTP 401: CC Switch local proxy failed while handling Codex endpoint /responses. Provider: dext_6; upstream_status: HTTP 401; cause: Access denied due to invalid subscription key or wrong API endpoint.' }] })) },
  failover: { requests: answer(base({ route: { ...route, failover: true, stack: [{ id: 'p1', name: '线路 A' }, { id: 'p2', name: '线路 B' }, { id: 'p3', name: '线路 C' }] } })) },
  running: { requests: answer(base({ job: { id: 'j', startedAt: Date.now() - 20e3, model: 'gpt-6.3-astra', effort: 'medium', route: route.current, kept: 0,
    samples: [{ state: 'complete', count: 120, expected: 120, ms: 900, error: null }, { state: 'streaming', count: 40, expected: 120, ms: 800, error: null }, { state: 'failed', count: 0, expected: 0, ms: null, error: 'HTTP 429' }] } })) },
  directUnusable: { requests: answer(base({ prefs: { model: 'gpt-6.3-astra', effort: 'medium', target: 'p9' },
    targets: [{ id: 'p9', name: 'OpenAI Official', host: '', models: [], api: 'responses', usable: false, reason: '没有 API 地址（官方登录或未配置）', current: true }] })) }
})
