// 模型指纹 Worker：在后台直接向当前 Codex 线路发送 3 条数字探针，不经过 Codex 会话。
import type { OrcaWorkerApi } from 'orca/worker'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { loadDetector, type Analysis, type Detector, type Output, type Sample } from './vendor/lmfpd.js'
import { knownModels, listTargets, observedUpstreams, readRoute, type Endpoint } from './route'
import type { Bank, Effort, Upstream, Job, Prefs, RunRecord, SampleView, State, Strength, Verdict } from './protocol'

const TOTAL = 3
const MAX_RECORDS = 60
const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh']
const DEFAULT_PREFS: Prefs = { model: 'gpt-6.3-astra', effort: 'medium', target: 'current' }

type Raw = { texts: string[]; outputs: Output[] }

function fail(message: string, code = 'conflict'): never {
  throw Object.assign(new Error(message), { code })
}

export function bare(model: string): string {
  return model.toLowerCase().trim().replace(/^.*\//, '')
    .replace(/[-_.]?(\d{4}-\d{2}-\d{2}|\d{8})$/, '').replace(/-latest$/, '')
    .replace(/[\s._]+/g, '-')
}

/** 名称不同写法视为同一模型：claude-opus-5-5、claude-opus-5.5、Claude Opus 5.5。 */
export function sameModel(model: string, ...names: (string | null | undefined)[]): boolean {
  const want = bare(model)
  return names.some(n => !!n && bare(n) === want)
}

/** 旧版本按严格名称比对，可能把同一模型的不同写法判成不符；读取时纠正。 */
function fixRecord(r: RunRecord): RunRecord {
  if (r.verdict !== 'mismatch' || !sameModel(r.model, r.top, r.topName)) return r
  const rank = r.candidates.findIndex(c => sameModel(r.model, c.model, c.name))
  return { ...r, verdict: 'match', targetRank: rank >= 0 ? rank + 1 : 1, note: null }
}

export function strengthOf(probability: number | null, results: Analysis['results']): Strength | null {
  if (probability !== null) return probability >= 0.95 ? 'high' : probability >= 0.7 ? 'mid' : 'low'
  if (results.length < 2) return null
  const gap = results[0].score - results[1].score
  return gap >= 0.5 ? 'mid' : 'low'
}

/** 把一轮检测结果折算成面板展示的结论。 */
export function judge(model: string, analysis: Analysis | null, samples: Sample[], cancelled: boolean, error: string | null) {
  const failed = samples.filter(s => s.state === 'failed')
  const result = {
    verdict: 'insufficient' as Verdict, top: null as string | null, topName: null as string | null,
    strength: null as Strength | null, probability: null as number | null,
    candidates: [] as RunRecord['candidates'], targetRank: null as number | null, note: null as string | null
  }
  if (analysis && analysis.results.length) {
    result.candidates = analysis.results.slice(0, 8).map(r => ({ model: r.model, name: r.display_name, score: r.score, probability: r.probability }))
    const rank = analysis.results.findIndex(r => sameModel(model, r.model, r.display_name))
    result.targetRank = rank >= 0 ? rank + 1 : null
    result.top = analysis.prediction || analysis.results[0].model
    result.topName = analysis.prediction_name || analysis.results[0].display_name
  }
  if (cancelled) {
    result.verdict = 'cancelled'
    result.note = '检测已取消，已完成的样本会保留，可以稍后补齐。'
    return result
  }
  if (!analysis || analysis.decision === 'unscorable') {
    if (samples.length && failed.length === samples.length) {
      result.verdict = 'route_error'
      result.note = failed[0].error ?? error ?? '请求失败'
    } else {
      result.note = error ?? analysis?.evidence.reason ?? '有效样本不足，无法评分。'
    }
    return result
  }
  if (analysis.decision === 'not_model') {
    result.note = '回答不像模型自然生成的数字序列，可能被线路改写或截断。'
    return result
  }
  if (analysis.decision === 'partial') {
    result.note = '有效样本不足 3 个，只能给出参考排名，不下结论。'
    return result
  }
  result.probability = analysis.probability
  result.strength = strengthOf(analysis.probability, analysis.results)
  result.verdict = sameModel(model, result.top, result.topName) ? 'match' : 'mismatch'
  if (result.verdict === 'mismatch' && result.targetRank === null)
    result.note = '参考库没有收录「' + model + '」，这里给出的是库内最接近的模型。'
  return result
}

function view(s: Sample): SampleView {
  return { state: s.state, count: s.count, expected: s.expected_count, ms: s.first_byte_ms, error: s.error }
}

function stamp(at: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
}

export default function activate(orca: OrcaWorkerApi): void {
  let job: Job | null = null
  let abort: AbortController | null = null
  let detector: Promise<Detector> | null = null
  let lastRoute: State['route'] | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const bankFile = join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'lmfpd', 'data.bin')
  const bank: Bank = { builtAt: null, sizeMb: null, fileAt: null, loaded: false, error: null }
  try { const st = statSync(bankFile); bank.sizeMb = Math.round(st.size / 1048576 * 10) / 10; bank.fileAt = st.mtimeMs } catch { /* 还没有缓存 */ }

  const getDetector = () => {
    detector ??= loadDetector().then(d => {
      bank.builtAt = d.builtAt; bank.loaded = true; bank.error = null
      try { const st = statSync(bankFile); bank.sizeMb = Math.round(st.size / 1048576 * 10) / 10; bank.fileAt = st.mtimeMs } catch { /* 忽略 */ }
      return d
    }, error => { detector = null; bank.error = error instanceof Error ? error.message : String(error); throw error })
    return detector
  }

  async function records(): Promise<RunRecord[]> {
    const v = await orca.storage.get('records')
    return Array.isArray(v) ? (v as unknown as RunRecord[]).map(fixRecord) : []
  }
  async function baselines(): Promise<Record<string, string>> {
    const v = await orca.storage.get('baselines')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {}
  }
  async function prefs(): Promise<Prefs> {
    const v = await orca.storage.get('prefs') as Partial<Prefs> | null
    const model = typeof v?.model === 'string' && v.model.trim() ? v.model.trim() : DEFAULT_PREFS.model
    const effort = EFFORTS.includes(v?.effort as Effort) ? v!.effort as Effort : DEFAULT_PREFS.effort
    const target = typeof v?.target === 'string' && v.target ? v.target : 'current'
    return { model, effort, target }
  }

  async function state(refreshRoute = false): Promise<State> {
    if (refreshRoute || !lastRoute) lastRoute = (await readRoute()).route
    const p = await prefs()
    const all = await listTargets()
    const picked = all.find(t => t.id === p.target)
    const models = [...new Set([p.model, ...(picked ? picked.models : await knownModels())])]
    const targets = all.map(({ endpoint: _e, ...t }) => t)
    return { route: lastRoute, job, records: await records(), baselines: await baselines(), prefs: p, models, bank: { ...bank }, targets }
  }

  async function statusBar(): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    let text = '指纹'
    let tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' = 'neutral'
    let icon: 'gauge' | 'check' | 'warning' | 'error' = 'gauge'
    let tooltip = '模型指纹：尚未检测'
    if (job) {
      const done = job.kept + job.samples.filter(s => !['queued', 'waiting', 'streaming'].includes(s.state)).length
      text = '指纹 ' + done + '/' + TOTAL
      tone = 'accent'
      tooltip = '正在检测 ' + job.model + (job.route ? ' · ' + job.route.name : '')
    } else {
      const last = (await records())[0]
      if (last) {
        const where = (last.route?.name ?? '未知线路') + ' · ' + last.model + ' · ' + new Date(last.at).toLocaleString()
        if (last.verdict === 'match') { text = '指纹一致'; tone = 'success'; icon = 'check' }
        else if (last.verdict === 'mismatch') { text = '指纹不符'; tone = 'danger'; icon = 'warning' }
        else if (last.verdict === 'route_error') { text = '指纹 · 线路故障'; icon = 'error' }
        else { text = '指纹未定'; tone = 'warning' }
        tooltip = '上次检测：' + where
      }
    }
    try { await orca.host.call('statusBar.update', { id: 'fp', text, tone, icon, tooltip }) } catch { /* 旧版 Orca 没有状态栏 */ }
  }

  async function broadcast(refreshRoute = false): Promise<State> {
    const s = await state(refreshRoute)
    orca.panels.post('fp.changed', s)
    void statusBar()
    return s
  }

  function scheduleBroadcast(): void {
    if (timer) return
    timer = setTimeout(() => { timer = null; void broadcast() }, 400)
  }

  async function run(recordId?: string): Promise<void> {
    if (job) fail('已有检测正在进行。')
    const p0 = await prefs()
    let endpoint: Endpoint
    let target: Upstream | null
    let api: 'responses' | 'chat_completions' = 'responses'
    let direct = false
    const t = p0.target !== 'current' ? (await listTargets()).find(x => x.id === p0.target) : undefined
    if (t) {
      if (!t.endpoint) fail(t.name + '：' + (t.reason ?? '不可用'), 'unavailable')
      endpoint = t.endpoint; api = t.api; direct = true
      target = { id: t.id, name: t.name }
    } else {
      const { route, endpoint: ep } = await readRoute()
      lastRoute = route
      if (route.status !== 'ready' || !ep) fail(route.message, 'unavailable')
      endpoint = ep; target = route.current
    }

    let model: string
    let effort: Effort
    let kept: Output[] = []
    let keptTexts: string[] = []
    if (recordId) {
      const old = (await records()).find(r => r.id === recordId) ?? fail('找不到这条记录。', 'invalid_params')
      const raw = await orca.storage.get('raw:' + recordId) as unknown as Raw | null
      model = old.model
      effort = old.effort
      kept = raw?.outputs ?? []
      keptTexts = raw?.texts ?? []
      if (kept.length >= TOTAL) fail('这条记录的样本已经齐了。', 'invalid_params')
    } else {
      ({ model, effort } = await prefs())
    }

    const need = TOTAL - kept.length
    const startedAt = Date.now()
    job = {
      id: String(startedAt), startedAt, model, effort, route: target, kept: kept.length,
      samples: Array.from({ length: need }, () => ({ state: 'queued', count: 0, expected: 0, ms: null, error: null }))
    }
    abort = new AbortController()
    await broadcast()

    let samples: Sample[] = []
    let analysis: Analysis | null = null
    let error: string | null = null
    let bank: string | null = null
    try {
      const d = await getDetector()
      bank = d.builtAt
      const result = await d.detect(
        { baseUrl: endpoint.baseUrl, apiKey: endpoint.token, model, effort, api, count: need, parallel: need, timeout: 180 },
        {
          signal: abort.signal,
          onSample: (i, s) => { if (job) { job.samples[i] = view(s); scheduleBroadcast() } }
        }
      )
      samples = result.samples
      error = result.error
      const fresh = samples.filter(s => s.text && (s.state === 'complete' || s.state === 'truncated'))
        .map(s => ({ text: s.text, expected_count: s.expected_count }))
      const outputs = [...kept, ...fresh].slice(0, TOTAL)
      analysis = kept.length ? (outputs.length ? d.analyze(outputs) : null) : result.analysis
      kept = outputs
      keptTexts = [...keptTexts, ...samples.map(s => s.raw_text || s.text || '')]
    } catch (e) {
      error = '参考库加载失败：' + (e instanceof Error ? e.message : String(e))
    }

    const cancelled = abort.signal.aborted
    const verdict = judge(model, analysis, samples, cancelled, error)
    const finishedAt = Date.now()
    const record: RunRecord = {
      id: job.id, at: finishedAt, model, effort, route: target,
      ...verdict,
      valid: analysis?.used_outputs ?? kept.length,
      total: TOTAL,
      upstreams: direct ? [target!] : await observedUpstreams(model, Math.floor(startedAt / 1000), Math.ceil(finishedAt / 1000)),
      reportedModels: [...new Set(samples.map(s => s.response_model).filter((m): m is string => !!m))],
      bank
    }
    const list = [record, ...(await records()).filter(r => r.id !== recordId)].slice(0, MAX_RECORDS)
    await orca.storage.set('records', list as never)
    await orca.storage.set('raw:' + record.id, { texts: keptTexts, outputs: kept } as never)
    if (recordId && recordId !== record.id) await orca.storage.delete('raw:' + recordId)
    for (const key of await orca.storage.keys())
      if (key.startsWith('raw:') && !list.some(r => 'raw:' + r.id === key)) await orca.storage.delete(key)

    job = null
    abort = null
    await broadcast()
    if (!cancelled) {
      const title = record.verdict === 'match' ? '模型指纹：一致'
        : record.verdict === 'mismatch' ? '模型指纹：观测特征不符'
        : record.verdict === 'route_error' ? '模型指纹：线路故障' : '模型指纹：无法判断'
      const body = record.verdict === 'mismatch'
        ? '请求 ' + model + '，最可能是 ' + (record.topName ?? record.top)
        : (record.route?.name ?? '') + ' · ' + model
      try { await orca.host.call('notifications.show', { title, body }) } catch { /* 通知失败不影响结果 */ }
    }
  }

  orca.panels.handle('fp.state', () => state())
  orca.panels.handle('fp.route', () => broadcast(true))
  orca.panels.handle('fp.prefs', async input => {
    const model = String(input.model ?? '').trim()
    if (!model) fail('请填写模型名称。', 'invalid_params')
    if (!EFFORTS.includes(input.effort)) fail('推理强度无效。', 'invalid_params')
    const old = await prefs()
    const target = typeof input.target === 'string' && input.target ? input.target : old.target
    let next = model
    if (target !== old.target && target !== 'current') {
      // 换供应商时，模型不在它的列表里就改成列表第一个
      const t = (await listTargets()).find(x => x.id === target) ?? fail('CC Switch 里找不到这个供应商。', 'invalid_params')
      if (t.models.length && !t.models.includes(model)) next = t.models[0]
    }
    await orca.storage.set('prefs', { model: next, effort: input.effort, target })
    return broadcast()
  })
  orca.panels.handle('fp.start', async input => {
    if (job) fail('已有检测正在进行。')
    const ready = run(input?.recordId)
    ready.catch(async e => {
      orca.log('检测失败：' + (e instanceof Error ? e.message : String(e)))
      job = null
      abort = null
      await broadcast()
    })
    // 等到任务真正开始（或者因线路问题被拒绝）再回答面板。
    for (let i = 0; i < 40 && !job; i++) {
      const settled = await Promise.race([ready.then(() => true, () => true), new Promise<false>(r => setTimeout(() => r(false), 100))])
      if (settled) break
    }
    if (!job) await ready
    return state()
  })
  orca.panels.handle('fp.cancel', async () => {
    abort?.abort()
    return state()
  })
  orca.panels.handle('fp.baseline', async ({ recordId }) => {
    const r = (await records()).find(x => x.id === recordId) ?? fail('找不到这条记录。', 'invalid_params')
    if (r.verdict !== 'match' && r.verdict !== 'mismatch') fail('只有完成评分的记录才能设为基线。', 'invalid_params')
    const all = await baselines()
    all[r.model + '|' + r.effort + '|' + (r.route?.id ?? 'unknown')] = r.id
    await orca.storage.set('baselines', all)
    return broadcast()
  })
  orca.panels.handle('fp.forget', async ({ recordId }) => {
    await orca.storage.set('records', (await records()).filter(r => r.id !== recordId) as never)
    await orca.storage.delete('raw:' + recordId)
    const all = await baselines()
    for (const k of Object.keys(all)) if (all[k] === recordId) delete all[k]
    await orca.storage.set('baselines', all)
    return broadcast()
  })
  orca.panels.handle('fp.raw', async ({ recordId }) => {
    const raw = await orca.storage.get('raw:' + recordId) as unknown as Raw | null
    return { texts: raw?.texts ?? [] }
  })
  orca.panels.handle('fp.export', async ({ recordId }) => {
    const r = (await records()).find(x => x.id === recordId) ?? fail('找不到这条记录。', 'invalid_params')
    const raw = await orca.storage.get('raw:' + recordId)
    const dir = join(homedir(), 'Downloads')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'model-fingerprint-' + stamp(r.at) + '.json')
    writeFileSync(path, JSON.stringify({ record: r, raw }, null, 2), 'utf8')
    return { path }
  })

  void statusBar()
  // 后台预加载参考库，面板能直接显示版本；失败时检测开始时还会再试。
  void getDetector().then(() => broadcast(), () => broadcast())
}
