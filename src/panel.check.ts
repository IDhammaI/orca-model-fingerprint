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
  history: { requests: answer(base({ records: [rec] })) }
})
