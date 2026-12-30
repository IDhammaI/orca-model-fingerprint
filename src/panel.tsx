// 模型指纹面板。布局沿用「会话续航」：Surface 卡片、标题加状态徽标、Tabs 分页。
import {
  atom, Badge, Box, Button, Callout, CodeView, Collapsible, EmptyState, Grid, Heading, IconButton,
  Input, KeyValue, List, ListItem, plugin, Progress, read, RelativeTime, Row, Select, set, Skeleton, Spinner, Tab, Table,
  Tabs, Text, update, type OrcaNode, type PanelContext, type Tone
} from 'orca'
import type { Effort, Job, RunRecord, State, Verdict } from './protocol'

const data = atom<State | null>(null)
const problem = atom<string | null>(null)
const notice = atom<string | null>(null)
const busy = atom<string | null>(null)
const tab = atom('tab', 'check', { persist: 'plugin' })
const picked = atom<string | null>(null)
const group = atom<string | null>(null)
const raws = atom<Record<string, string[]>>({})

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'low', label: 'low' }, { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' }, { value: 'xhigh', label: 'xhigh' }
]
const VERDICT: Record<Verdict, { label: string; tone: Tone }> = {
  match: { label: '一致', tone: 'success' },
  mismatch: { label: '不符', tone: 'danger' },
  insufficient: { label: '无法判断', tone: 'warning' },
  route_error: { label: '线路故障', tone: 'neutral' },
  cancelled: { label: '已取消', tone: 'neutral' }
}
const STRENGTH = { high: '高', mid: '中', low: '低' } as const

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

async function call<T>(label: string, run: () => Promise<T>): Promise<T | undefined> {
  set(busy, label)
  set(problem, null)
  try {
    const answer = await run()
    if (answer && typeof answer === 'object' && 'route' in answer) set(data, answer as unknown as State)
    return answer
  } catch (e) {
    set(problem, message(e))
  } finally {
    set(busy, null)
  }
}

const refresh = () => call('route', () => plugin.request('fp.route'))
const start = (recordId?: string) => call('start', () => plugin.request('fp.start', recordId ? { recordId } : {}))
const cancel = () => call('cancel', () => plugin.request('fp.cancel'))
const savePrefs = (model: string, effort: Effort, target?: string) => call('prefs', () => plugin.request('fp.prefs', { model, effort, target: target ?? read(data)?.prefs.target ?? 'current' }))

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('fp.changed', s => set(data, s)))
  void call('route', () => plugin.request('fp.route'))
}

function Surface({ children, tint = 'card' }: { children?: OrcaNode; tint?: 'card' | 'muted' }) {
  return <Box background={tint} border radius="md" padding="md" gap="sm" minWidth={0} shrink={false}>{children}</Box>
}

function host(url: string | null): string {
  if (!url) return ''
  try { return new URL(url).host } catch { return url }
}

/** 当前选中的检测对象能不能发起检测，以及它在记录里的线路 id。 */
function selection(s: State): { ready: boolean; id: string | null } {
  const t = s.prefs.target !== 'current' ? (s.targets ?? []).find(x => x.id === s.prefs.target) : undefined
  return t ? { ready: t.usable, id: t.id } : { ready: s.route.status === 'ready', id: s.route.current?.id ?? null }
}

function RouteCard({ s }: { s: State }) {
  const r = s.route
  const badge: [string, Tone] = r.status === 'ready' ? (r.baseUrl && /127\.0\.0\.1|localhost/.test(r.baseUrl) ? ['代理在线', 'success'] : ['直连', 'neutral'])
    : r.status === 'offline' ? ['离线', 'danger'] : r.status === 'unsupported' ? ['不支持', 'warning'] : ['读取失败', 'danger']
  const checks = r.checks ?? []
  const passed = checks.filter(c => c.ok).length
  const others = (r.providers ?? []).filter(p => p.id !== r.current?.id)
  return <Surface>
    <Row justify="between" align="center" gap="sm">
      <Text size="sm" muted>CC Switch 当前线路</Text>
      <Badge tone={badge[1]}>{badge[0]}</Badge>
    </Row>
    <Box gap="none" minWidth={0}>
      <Heading level={2}>{r.current?.name ?? '未识别线路'}</Heading>
      <Text size="sm" muted truncate>Codex · {host(r.baseUrl) || '未配置地址'}{r.failover ? ' · 故障切换 ' + r.stack.length + ' 个上游' : ''}</Text>
    </Box>
    {r.status !== 'ready' && <Callout tone={r.status === 'unsupported' ? 'warning' : 'danger'} icon="warning">
      <Text size="sm">{r.message}</Text>
      <Button size="sm" variant="outline" icon="refresh" disabled={!!read(busy)} onPress={refresh}>
        {read(busy) === 'route' ? '正在读取…' : '重新读取线路'}</Button>
    </Callout>}
    {r.status === 'ready' && r.failover && <Callout tone="warning" icon="warning">
      <Text size="sm">故障切换已开启（{r.stack.map(u => u.name).join('、')}）。切换时不同样本可能来自不同上游，结果会混杂。</Text>
    </Callout>}
    {checks.length > 0 && <Collapsible title="环境检查" description={passed + ' / ' + checks.length + ' 项通过'} defaultOpen={r.status !== 'ready'}>
      <List label="环境检查">
        {checks.map(c => <ListItem key={c.label} icon={c.ok ? 'check' : 'error'} title={c.label} description={c.detail} />)}
      </List>
    </Collapsible>}
    {others.length > 0 && <Collapsible title="其他 Codex 线路" description={others.length + ' 条 · 在 CC Switch 中切换'}>
      <Row gap="xs" wrap>{others.map(p => <Badge key={p.id}>{p.name}</Badge>)}</Row>
      <Text size="sm" muted>插件只检测当前线路。想对比别的线路，在 CC Switch 切换后点右上角刷新再检测。</Text>
    </Collapsible>}
  </Surface>
}

function Params({ s, disabled }: { s: State; disabled: boolean }) {
  const p = s.prefs
  const options = s.models.map(m => ({ value: m, label: m }))
  const targets = s.targets ?? []
  const chosen = targets.find(t => t.id === p.target)
  const direct = p.target !== 'current'
  const ready = direct ? !!chosen?.usable : s.route.status === 'ready'
  const targetOptions = [
    { value: 'current', label: 'CC Switch 当前线路（经代理）' + (s.route.current ? ' · ' + s.route.current.name : '') },
    ...targets.map(t => ({ value: t.id, label: t.name + (t.host ? ' · ' + t.host : ''), disabled: !t.usable }))
  ]
  return <Surface>
    <Row justify="between" align="center">
      <Text weight="semibold">检测参数</Text>
      <Text size="sm" muted>3 条探针 · 并发发送</Text>
    </Row>
    <Select label="检测对象" value={direct && !chosen ? 'current' : p.target} options={targetOptions} disabled={disabled}
      onChange={v => savePrefs(p.model, p.effort, v)} />
    {direct && chosen && <Text size="sm" muted>直连 {chosen.host}，用该供应商自己的密钥，不经过 CC Switch 代理和故障切换{chosen.api === 'chat_completions' ? ' · Chat Completions 接口' : ''}。</Text>}
    {direct && !chosen && <Callout tone="warning" icon="warning"><Text size="sm">之前选的供应商已经不在 CC Switch 里，已回到当前线路。</Text></Callout>}
    <Grid columns={2} gap="sm">
      <Select label="请求模型" value={p.model} options={options} disabled={disabled}
        onChange={v => savePrefs(v, p.effort)} />
      <Select label="推理强度" value={p.effort} options={EFFORTS} disabled={disabled}
        onChange={v => savePrefs(p.model, v as Effort)} />
    </Grid>
    <Collapsible title="使用其他模型名称" description="列表里没有时手动输入">
      <Box paddingY="sm">
        <Input label="模型名称" placeholder="输入后按回车，例如 gpt-6.3-sol" disabled={disabled}
          onSubmit={v => { if (v.trim()) void savePrefs(v.trim(), p.effort) }} />
      </Box>
    </Collapsible>
    <Button icon="play" disabled={disabled || !ready} onPress={() => start()}>
      {read(busy) === 'start' ? '正在开始…' : ready ? '开始检测' + (direct && chosen ? ' · ' + chosen.name : '') : direct ? (chosen?.reason ?? '这个供应商不可用') : '线路就绪后可检测'}
    </Button>
    <Text size="sm" muted>后台运行，不打开会话，不产生会话标签 · 消耗 3 次请求</Text>
  </Surface>
}

function Stat({ label, value, hint, tone }: { label: string; value: OrcaNode; hint?: OrcaNode; tone?: Tone }) {
  return <Box background="muted" radius="md" padding="sm" gap="none" minWidth={0}>
    <Text size="sm" muted>{label}</Text>
    <Text weight="semibold" tone={tone}>{value}</Text>
    {hint && <Text size="sm" muted truncate>{hint}</Text>}
  </Box>
}

function Overview({ s }: { s: State }) {
  const sel = selection(s).id
  const here = s.records.filter(r => (r.route?.id ?? null) === sel)
  const scored = here.filter(r => r.verdict === 'match' || r.verdict === 'mismatch')
  const ok = scored.filter(r => r.verdict === 'match').length
  const last = here[0]
  const key = s.prefs.model + '|' + s.prefs.effort + '|' + (sel ?? 'unknown')
  const base = s.records.find(r => r.id === s.baselines[key])
  return <Surface>
    <Row justify="between" align="center">
      <Text weight="semibold">所选对象的历史</Text>
      <Text size="sm" muted>{here.length ? '共 ' + here.length + ' 次' : '还没测过'}</Text>
    </Row>
    <Grid columns={3} gap="sm">
      <Stat label="一致率" value={scored.length ? Math.round(ok / scored.length * 100) + '%' : '—'}
        hint={scored.length ? ok + ' / ' + scored.length + ' 次' : '暂无评分'} tone={scored.length ? (ok === scored.length ? 'success' : 'danger') : undefined} />
      <Stat label="上次结论" value={last ? VERDICT[last.verdict].label : '—'} tone={last ? VERDICT[last.verdict].tone : undefined}
        hint={last ? <RelativeTime at={last.at} /> : '未检测'} />
      <Stat label="基线" value={base ? '已设置' : '未设置'} hint={base ? <RelativeTime at={base.at} /> : s.prefs.model} />
    </Grid>
  </Surface>
}

function BankCard({ s }: { s: State }) {
  const b = s.bank
  const items = [
    { label: '参考库版本', value: b?.builtAt ? b.builtAt.slice(0, 10) : b?.loaded === false && !b?.error ? '正在加载…' : '未知' },
    { label: '本地缓存', value: b?.sizeMb ? b.sizeMb + ' MB' : '没有缓存，首次检测时下载' },
    { label: '检测引擎', value: 'lmfpd-sdk 0.4.0' }
  ]
  return <Collapsible title="检测原理与参考库" description={b?.builtAt ? '参考库 ' + b.builtAt.slice(0, 10) : '数字探针 + 输出分布比对'}>
    <Box gap="sm" paddingY="sm">
      <List label="检测步骤">
        <ListItem icon="zap" title="1. 发送数字探针" description="让模型续写随机数字序列，每个模型的数字偏好像指纹一样稳定。" />
        <ListItem icon="database" title="2. 比对参考库" description="把 3 个样本的分布和库里收录的模型逐一比对，算出相似度排名。" />
        <ListItem icon="flag" title="3. 给出结论" description="排第一的是请求的模型就算一致；样本不足或线路报错不下结论。" />
      </List>
      {b?.error && <Callout tone="warning" icon="warning"><Text size="sm">参考库加载失败：{b.error}</Text></Callout>}
      <KeyValue label="参考库" items={items} />
    </Box>
  </Collapsible>
}

const SAMPLE: Record<string, { label: string; tone: Tone }> = {
  queued: { label: '排队', tone: 'neutral' }, waiting: { label: '等待响应', tone: 'accent' },
  streaming: { label: '生成中', tone: 'accent' }, complete: { label: '完成', tone: 'success' },
  truncated: { label: '被截断', tone: 'warning' }, failed: { label: '失败', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' }
}

function Running({ job }: { job: Job }) {
  const finished = job.samples.filter(x => !['queued', 'waiting', 'streaming'].includes(x.state)).length
  const done = job.kept + finished
  const partial = job.samples.reduce((n, x) => n + (x.expected ? Math.min(1, x.count / x.expected) : 0), 0)
  return <Box gap="md" minWidth={0}>
    <Row gap="xs" wrap>
      {[job.route?.name ?? '未知线路', job.model, job.effort].map(t => <Badge key={t}>{t}</Badge>)}
    </Row>
    <Surface>
      <Row justify="between" align="center">
        <Text weight="semibold">样本 {done} / 3</Text>
        <Text size="sm" muted>已用 <RelativeTime at={job.startedAt} format="duration" /></Text>
      </Row>
      <Progress label="检测进度" labelHidden value={Math.round(((job.kept + partial) / 3) * 100)} />
      {job.kept > 0 && <Text size="sm" muted>沿用上次的 {job.kept} 个有效样本，只补发 {job.samples.length} 条。</Text>}
      {job.samples.map((x, i) => {
        const tag = SAMPLE[x.state] ?? SAMPLE.queued
        const detail = x.state === 'failed' ? (x.error ?? '请求失败')
          : x.state === 'queued' ? '等待发送'
          : x.expected ? '已收到 ' + x.count + ' / ' + x.expected + ' 个数字' : '已发送'
        return <Row key={'s' + i} justify="between" align="center" gap="sm">
          <Box grow minWidth={0} gap="none">
            <Text>样本 {job.kept + i + 1}</Text>
            <Text size="sm" muted truncate>{detail}</Text>
          </Box>
          <Badge tone={tag.tone}>{tag.label}</Badge>
        </Row>
      })}
    </Surface>
    <Text size="sm" muted>关闭面板后检测仍会继续，完成时发送通知。</Text>
    <Button variant="outline" icon="stop" disabled={read(busy) === 'cancel'} onPress={cancel}>取消检测</Button>
    <Text size="sm" muted>已完成的样本会保留，可以稍后补齐。</Text>
  </Box>
}

function headline(r: RunRecord): { title: string; body: string; tone: Tone } {
  const top = r.topName ?? r.top ?? '未知'
  switch (r.verdict) {
    case 'match': return { tone: 'success', title: '观测特征与 ' + r.model + ' 一致', body: '最可能匹配 ' + top + '。' }
    case 'mismatch': return { tone: 'danger', title: '观测特征与 ' + r.model + ' 不符', body: '最可能匹配 ' + top + (r.targetRank ? '，目标模型排第 ' + r.targetRank + ' 位。' : '。') }
    case 'route_error': return { tone: 'neutral', title: '线路故障，未进行判断', body: (r.note ?? '请求失败') + '。这不代表模型不一致。' }
    case 'cancelled': return { tone: 'neutral', title: '已取消 · 部分完成', body: '保留了 ' + r.valid + ' / 3 个样本。' }
    default: return { tone: 'warning', title: '样本不足，无法判断', body: r.note ?? '有效样本不足。' }
  }
}

function baselineKey(r: RunRecord): string {
  return r.model + '|' + r.effort + '|' + (r.route?.id ?? 'unknown')
}

function RawAnswers({ r }: { r: RunRecord }) {
  const texts = read(raws)[r.id]
  return <Collapsible title="原始回答" onChange={open => {
    if (open && !texts) void plugin.request('fp.raw', { recordId: r.id })
      .then(a => update(raws, m => ({ ...m, [r.id]: a.texts })), e => set(problem, message(e)))
  }}>
    {!texts ? <Spinner label="正在读取" /> : !texts.length ? <Text size="sm" muted>没有保存原始回答。</Text>
      : <Box gap="sm">{texts.map((t, i) => <CodeView key={'raw' + i} label={'样本 ' + (i + 1)} code={t || '（空）'} wrap maxHeight="sm" />)}</Box>}
  </Collapsible>
}

function Result({ r, s, current }: { r: RunRecord; s: State; current: boolean }) {
  const h = headline(r)
  const scored = r.verdict === 'match' || r.verdict === 'mismatch'
  const isBaseline = s.baselines[baselineKey(r)] === r.id
  const mixed = (r.upstreams?.length ?? 0) > 1
  const disabled = !!read(busy) || !!s.job || !selection(s).ready
  const items = [
    ...(r.strength ? [{ label: '匹配强度', value: STRENGTH[r.strength] }] : []),
    { label: '有效样本', value: r.valid + ' / ' + r.total },
    { label: '线路', value: r.route?.name ?? '未知' },
    { label: '实际上游', value: r.upstreams ? r.upstreams.map(u => u.name).join('、') : '无法读取', tone: mixed ? 'warning' as Tone : undefined },
    ...(r.reportedModels.length ? [{ label: '上游自报模型', value: r.reportedModels.join('、'), code: true }] : []),
    { label: '推理强度', value: r.effort },
    ...(r.bank ? [{ label: '参考库', value: r.bank.slice(0, 10) }] : [])
  ]
  const missing = 3 - r.valid
  return <Box gap="md" minWidth={0}>
    <Callout tone={h.tone} title={h.title}><Text size="sm">{h.body}</Text></Callout>
    {mixed && <Callout tone="warning" icon="warning"><Text size="sm">检测期间发生了线路切换，样本分别来自 {r.upstreams!.length} 个上游，结果不可靠。</Text></Callout>}
    <Surface>
      <Row justify="between" align="center">
        <Text weight="semibold">{current ? '本次结果' : '检测详情'}</Text>
        <Text size="sm" muted><RelativeTime at={r.at} /></Text>
      </Row>
      <KeyValue label="检测详情" items={items} />
      {r.note && scored && <Text size="sm" muted>{r.note}</Text>}
    </Surface>
    {r.candidates.length > 0 && <Collapsible title="候选排名" description={'前 ' + r.candidates.length + ' 名'} defaultOpen={r.verdict === 'mismatch'}>
      <Table label="候选排名" maxHeight="sm"
        columns={[{ key: 'rank', label: '#', width: 'xs' }, { key: 'name', label: '模型' }, { key: 'score', label: '得分', align: 'end', width: 'xs' }]}
        rows={r.candidates.map((c, i) => ({ key: c.model + i, cells: {
          rank: i + 1, name: c.name + (c.model.toLowerCase() === r.model.toLowerCase() ? '（目标）' : ''),
          score: c.probability !== null ? (c.probability * 100).toFixed(1) + '%' : c.score.toFixed(3)
        } }))} />
      <Text size="sm" muted>排名只在参考库收录的模型里比较，不能作为身份证明。</Text>
    </Collapsible>}
    {r.verdict === 'mismatch' && <Collapsible title="可能的原因">
      <Text size="sm" muted>线路把请求转给了其他模型；或者参考库还没有收录该模型的新版本。换一组探针复测可以排除偶然性。</Text>
    </Collapsible>}
    <RawAnswers r={r} />
    <Row gap="sm" wrap>
      {(r.verdict === 'cancelled' || r.verdict === 'insufficient') && missing > 0 && r.valid > 0
        ? <Button icon="play" disabled={disabled} onPress={() => start(r.id)}>补齐 {missing} 个样本</Button>
        : <Button icon="refresh" disabled={disabled} onPress={() => start()}>{r.verdict === 'route_error' ? '重新检测' : '换探针复测'}</Button>}
      {scored && <Button variant="outline" icon="star" disabled={isBaseline || !!read(busy)}
        onPress={() => call('baseline', () => plugin.request('fp.baseline', { recordId: r.id }))}>{isBaseline ? '已是基线' : '设为基线'}</Button>}
      <IconButton icon="download" label="导出 JSON 到下载文件夹" variant="ghost" onPress={async () => {
        const a = await call('export', () => plugin.request('fp.export', { recordId: r.id }))
        if (a) set(notice, '已导出到 ' + a.path)
      }} />
      <IconButton icon="delete" label="删除这条记录" variant="ghost" disabled={!!read(busy)} onPress={() => {
        set(picked, null)
        return call('forget', () => plugin.request('fp.forget', { recordId: r.id }))
      }} />
    </Row>
  </Box>
}

function Check({ s }: { s: State }) {
  const last = s.records[0]
  return <Box gap="md" minWidth={0}>
    <RouteCard s={s} />
    {s.job ? <Running job={s.job} /> : <>
      <Params s={s} disabled={!!read(busy)} />
      {last ? <Result r={last} s={s} current /> : <Callout tone="accent" icon="lightbulb" title="还没有检测记录">
        <Text size="sm">选好模型后点「开始检测」。约 1 分钟出结果，期间可以关掉面板，完成时会发通知。</Text>
      </Callout>}
      <Overview s={s} />
    </>}
    <BankCard s={s} />
  </Box>
}

function groupKey(r: RunRecord) { return r.model + ' · ' + r.effort }

function Records({ s }: { s: State }) {
  if (!s.records.length) return <Box gap="md" minWidth={0}>
    <EmptyState icon="file-text" title="还没有检测记录" description="完成一次检测后，这里会按「模型 + 推理强度」分组，对比各条线路的结果。">
      <Button icon="play" variant="outline" onPress={() => set(tab, 'check')}>去检测</Button>
    </EmptyState>
    <Surface tint="muted">
      <Text weight="semibold">记录页会显示</Text>
      <List label="记录页内容">
        <ListItem icon="bar-chart-3" title="线路对比" description="同一模型在不同线路上的检测次数、最可能的模型和结论。" />
        <ListItem icon="star" title="基线" description="把一次可信的结果设为基线，之后的检测和它对照。" />
        <ListItem icon="download" title="导出与原始回答" description="每条记录都能导出 JSON，或查看模型的原始回答。" />
      </List>
    </Surface>
  </Box>
  const groups = [...new Set(s.records.map(groupKey))]
  const g = read(group) && groups.includes(read(group)!) ? read(group)! : groups[0]
  const inGroup = s.records.filter(r => groupKey(r) === g)
  const byRoute = new Map<string, RunRecord[]>()
  for (const r of inGroup) {
    const k = r.route?.id ?? 'unknown'
    byRoute.set(k, [...(byRoute.get(k) ?? []), r])
  }
  const baselineIds = new Set(Object.values(s.baselines))
  const chosen = s.records.find(r => r.id === read(picked)) ?? null
  return <Box gap="md" minWidth={0}>
    {groups.length > 1 && <Select label="模型与推理强度" value={g} options={groups.map(x => ({ value: x, label: x }))}
      onChange={v => set(group, v)} />}
    <Surface>
      <Row justify="between" align="center"><Text weight="semibold">线路对比</Text><Text size="sm" muted>{g}</Text></Row>
      <Table label="线路对比"
        columns={[{ key: 'route', label: '线路' }, { key: 'n', label: '次数', align: 'end', width: 'xs' }, { key: 'top', label: '最可能' }, { key: 'v', label: '结论' }]}
        rows={[...byRoute.entries()].map(([k, list]) => {
          const scored = list.filter(r => r.verdict === 'match' || r.verdict === 'mismatch')
          const bad = scored.filter(r => r.verdict === 'mismatch').length
          const star = list.some(r => baselineIds.has(r.id)) ? '★ ' : ''
          return { key: k, cells: {
            route: star + (list[0].route?.name ?? '未知'), n: list.length,
            top: scored[0]?.topName ?? scored[0]?.top ?? '—',
            v: !scored.length ? '未评分' : bad ? bad + ' 次不符' : '一致'
          } }
        })} />
      {Object.entries(s.baselines).filter(([k]) => k.startsWith(g.replace(' · ', '|') + '|')).map(([k, id]) => {
        const b = s.records.find(r => r.id === id)
        return b ? <Text key={k} size="sm" muted>★ 基线：{b.route?.name ?? '未知'} · {new Date(b.at).toLocaleDateString()} · {b.valid}/3 样本{b.strength ? ' · 匹配强度' + STRENGTH[b.strength] : ''}</Text> : null
      })}
    </Surface>
    <Surface>
      <Text weight="semibold">全部记录</Text>
      <Table label="全部记录" maxHeight="md" selectionMode="single" selected={chosen ? [chosen.id] : []}
        onSelectionChange={({ keys }) => set(picked, keys[0] ?? null)}
        columns={[{ key: 'at', label: '时间', width: 'sm' }, { key: 'route', label: '线路' }, { key: 'v', label: '结论' }]}
        rows={s.records.map(r => ({ key: r.id, cells: {
          at: { type: 'relative', at: r.at, format: 'short' },
          route: (baselineIds.has(r.id) ? '★ ' : '') + (r.route?.name ?? '未知'),
          v: VERDICT[r.verdict].label + (r.verdict === 'mismatch' && r.top ? ' · ' + (r.topName ?? r.top) : '')
        } }))} />
      <Text size="sm" muted>选中一条记录查看详情。</Text>
    </Surface>
    {chosen && <Result r={chosen} s={s} current={false} />}
  </Box>
}

function status(s: State): [string, Tone] {
  if (s.job) return ['检测中', 'accent']
  if (!selection(s).ready) return ['线路未就绪', 'warning']
  const last = s.records[0]
  if (!last) return ['就绪', 'success']
  return [VERDICT[last.verdict].label, VERDICT[last.verdict].tone]
}

export default function Panel() {
  const s = read(data)
  const error = read(problem)
  const note = read(notice)
  if (!s) return error
    ? <EmptyState icon="error" title="无法读取检测状态" description={error}><Button icon="refresh" onPress={refresh}>重新加载</Button></EmptyState>
    : <Box gap="md"><Heading level={1}>模型指纹</Heading><Skeleton shape="block" label="正在读取线路" /><Skeleton lines={4} /><Skeleton shape="block" /></Box>
  const [label, tone] = status(s)
  return <Box gap="md" minWidth={0}>
    <Row justify="between" align="center" gap="sm">
      <Row align="center" gap="sm"><Heading level={1}>模型指纹</Heading><Badge tone={tone}>{label}</Badge></Row>
      <IconButton icon="refresh" label="重新读取线路" size="sm" variant="ghost" disabled={!!read(busy)} onPress={refresh} />
    </Row>
    {error && <Callout tone="danger" icon="error"><Text size="sm">{error}</Text></Callout>}
    {note && <Callout tone="success" icon="check"><Text size="sm">{note}</Text>
      <Button size="sm" variant="ghost" onPress={() => set(notice, null)}>知道了</Button></Callout>}
    <Tabs label="模型指纹视图" value={read(tab)} onChange={v => set(tab, v)}>
      <Tab value="check" icon="gauge" label="检测" />
      <Tab value="records" icon="file-text" label={s.records.length ? '记录 ' + s.records.length : '记录'} />
    </Tabs>
    {read(tab) === 'records' ? <Records s={s} /> : <Check s={s} />}
  </Box>
}
