// 模型指纹面板：一张检测卡（对象、参数、主按钮），一个结论块，其余信息收进折叠。
import {
  atom, Badge, Box, Button, Callout, CodeView, Collapsible, EmptyState, Grid, Heading, IconButton,
  Input, KeyValue, List, ListItem, Separator, Stack, plugin, Progress, read, RelativeTime, Row, Select, set, Skeleton, Spinner, Tab, Table,
  Tabs, Text, update, type IconName, type OrcaNode, type PanelContext, type Tone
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

function TargetCard({ s }: { s: State }) {
  const r = s.route
  const p = s.prefs
  const disabled = !!read(busy)
  const targets = s.targets ?? []
  const chosen = p.target !== 'current' ? targets.find(t => t.id === p.target) : undefined
  const lost = p.target !== 'current' && !chosen
  const ready = selection(s).ready
  const proxy = !!r.baseUrl && /127\.0\.0\.1|localhost/.test(r.baseUrl)
  const badge: [string, Tone] = chosen ? (chosen.usable ? ['直连', 'neutral'] : ['不可用', 'warning'])
    : r.status === 'ready' ? (proxy ? ['代理在线', 'success'] : ['直连', 'neutral'])
    : r.status === 'offline' ? ['离线', 'danger'] : r.status === 'unsupported' ? ['不支持', 'warning'] : ['读取失败', 'danger']
  const name = chosen ? chosen.name : r.current?.name ?? '未识别线路'
  const sub = chosen ? '直连 ' + (chosen.host || '未配置地址') + ' · 供应商密钥' + (chosen.api === 'chat_completions' ? ' · Chat Completions' : '')
    : (proxy ? '经 CC Switch 代理 · ' : 'Codex · ') + (host(r.baseUrl) || '未配置地址')
  const reason = chosen ? (chosen.usable ? null : chosen.reason ?? '这个供应商不可用') : r.status === 'ready' ? null : '线路就绪后可检测'
  const checks = r.checks ?? []
  const passed = checks.filter(c => c.ok).length
  const others = (r.providers ?? []).filter(x => x.id !== r.current?.id)
  const more = [
    checks.length ? (chosen ? 'CC Switch：' : '') + '环境检查 ' + passed + '/' + checks.length : '',
    others.length ? '其他线路 ' + others.length + ' 条' : '',
    '手动模型名'
  ].filter(Boolean).join(' · ')
  return <Surface>
    <Row justify="between" align="center" gap="sm">
      <Box grow minWidth={0} gap="none">
        <Text weight="semibold" truncate>{name}</Text>
        <Text size="sm" muted truncate>{sub}</Text>
      </Box>
      <Badge tone={badge[1]}>{badge[0]}</Badge>
    </Row>
    {!chosen && r.status !== 'ready' && <Callout tone={r.status === 'unsupported' ? 'warning' : 'danger'} icon="warning">
      <Text size="sm">{r.message}</Text>
      <Button size="sm" variant="outline" icon="refresh" disabled={disabled} onPress={refresh}>
        {read(busy) === 'route' ? '正在读取…' : '重新读取线路'}</Button>
    </Callout>}
    {!chosen && r.status === 'ready' && r.failover && <Callout tone="warning" icon="warning">
      <Text size="sm">故障切换已开启（{r.stack.length} 个上游），样本可能混杂。</Text>
    </Callout>}
    {lost && <Callout tone="warning" icon="warning"><Text size="sm">之前选的供应商已不在 CC Switch 里，已回到当前线路。</Text></Callout>}
    <Select label="检测对象" labelHidden value={lost ? 'current' : p.target} disabled={disabled}
      options={[{ value: 'current', label: 'CC Switch 当前线路（经代理）' }, ...targets.map(t => ({ value: t.id, label: t.name + (t.host ? ' · ' + t.host : ''), disabled: !t.usable }))]}
      onChange={v => savePrefs(p.model, p.effort, v)} />
    <Grid columns={2} gap="sm">
      <Select label="请求模型" value={p.model} options={s.models.map(m => ({ value: m, label: m }))} disabled={disabled}
        onChange={v => savePrefs(v, p.effort)} />
      <Select label="推理强度" value={p.effort} options={EFFORTS} disabled={disabled}
        onChange={v => savePrefs(p.model, v as Effort)} />
    </Grid>
    <Stack gap="xs" align="stretch">
      <Button variant="solid" tone="accent" icon="play" disabled={disabled || !ready} onPress={() => start()}>
        {read(busy) === 'start' ? '正在开始…' : '开始检测'}</Button>
      {reason ? <Text size="sm" tone="warning">{reason}</Text>
        : <Text size="sm" muted>3 条探针并发 · 后台运行，约 1 分钟</Text>}
    </Stack>
    <Separator />
    <Collapsible title="更多设置" description={more} defaultOpen={!chosen && r.status !== 'ready'}>
      <Box gap="sm" paddingY="sm">
        <Input label="其他模型名称" placeholder="输入后按回车，例如 gpt-6.3-sol" disabled={disabled}
          onSubmit={v => { if (v.trim()) void savePrefs(v.trim(), p.effort) }} />
        {checks.length > 0 && <List label="环境检查">
          {checks.map(c => <ListItem key={c.label} icon={c.ok ? 'check' : 'error'} title={c.label} description={c.detail} />)}
          {r.failover && <ListItem icon="layers" title="故障切换上游" description={r.stack.map(u => u.name).join('、')} />}
        </List>}
        {others.length > 0 && <Box gap="xs">
          <Row gap="xs" wrap>{others.map(x => <Badge key={x.id}>{x.name}</Badge>)}</Row>
          <Text size="sm" muted>经代理检测只走当前线路；在 CC Switch 切换后点刷新。</Text>
        </Box>}
      </Box>
    </Collapsible>
  </Surface>
}

function Stat({ label, value, hint, tone }: { label: string; value: OrcaNode; hint?: OrcaNode; tone?: Tone }) {
  return <Box background="muted" radius="md" padding="sm" gap="none" minWidth={0}>
    <Text size="sm" muted>{label}</Text>
    <Text weight="semibold" tone={tone} truncate>{value}</Text>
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
      <Text weight="semibold" truncate>{(s.prefs.target !== 'current' ? (s.targets ?? []).find(t => t.id === s.prefs.target)?.name : null) ?? s.route.current?.name ?? '当前线路'} 的历史</Text>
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

const SAMPLE: Record<string, { label: string; icon: IconName }> = {
  queued: { label: '排队', icon: 'more' }, waiting: { label: '等待响应', icon: 'activity' },
  streaming: { label: '生成中', icon: 'activity' }, complete: { label: '完成', icon: 'check' },
  truncated: { label: '被截断', icon: 'warning' }, failed: { label: '失败', icon: 'error' },
  cancelled: { label: '已取消', icon: 'close' }
}

function Running({ job }: { job: Job }) {
  const finished = job.samples.filter(x => !['queued', 'waiting', 'streaming'].includes(x.state)).length
  const done = job.kept + finished
  const partial = job.samples.reduce((n, x) => n + (x.expected ? Math.min(1, x.count / x.expected) : 0), 0)
  return <Surface>
    <Row justify="between" align="center" gap="sm">
      <Text weight="semibold">检测中 · 样本 {done} / 3</Text>
      <Text size="sm" muted>已用 <RelativeTime at={job.startedAt} format="duration" /></Text>
    </Row>
    <Text size="sm" muted truncate>{(job.route?.name ?? '未知线路') + ' · ' + job.model + ' · ' + job.effort}</Text>
    {job.kept > 0 && <Text size="sm" muted>沿用 {job.kept} 个有效样本，补发 {job.samples.length} 条</Text>}
    <Progress label="检测进度" labelHidden value={Math.round(((job.kept + partial) / 3) * 100)} />
    <List label="样本进度">
      {job.samples.map((x, i) => {
        const tag = SAMPLE[x.state] ?? SAMPLE.queued
        const detail = x.state === 'failed' ? (x.error ?? '请求失败')
          : x.state === 'queued' ? '等待发送'
          : x.expected ? '已收到 ' + x.count + ' / ' + x.expected + ' 个数字' : '已发送'
        return <ListItem key={'s' + i} icon={tag.icon} title={'样本 ' + (job.kept + i + 1) + ' · ' + tag.label} description={detail} />
      })}
    </List>
    <Stack gap="xs" align="stretch">
      <Button variant="outline" tone="danger" icon="stop" disabled={read(busy) === 'cancel'} onPress={cancel}>取消检测</Button>
      <Text size="sm" muted>可以关闭面板，完成时通知；已完成的样本会保留。</Text>
    </Stack>
  </Surface>
}

function headline(r: RunRecord): { title: string; body: string } {
  const top = r.topName ?? r.top ?? '未知'
  switch (r.verdict) {
    case 'match': return { title: '与 ' + r.model + ' 一致', body: '最可能匹配 ' + top + '。' }
    case 'mismatch': return { title: '与 ' + r.model + ' 不符', body: '最可能是 ' + top + (r.targetRank ? '，目标模型排第 ' + r.targetRank + ' 位。' : '。') }
    case 'route_error': return { title: '线路故障，未作判断', body: '请求没有成功，这不代表模型不一致。' }
    case 'cancelled': return { title: '已取消 · 保留 ' + r.valid + ' / 3 个样本', body: '可以稍后补齐剩下的样本。' }
    default: return { title: '样本不足，无法判断', body: '有效样本 ' + r.valid + ' / 3。' }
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

const STRENGTH_TONE: Record<string, Tone> = { high: 'success', mid: 'warning', low: 'danger' }

function Result({ r, s, current }: { r: RunRecord; s: State; current: boolean }) {
  const h = headline(r)
  const v = VERDICT[r.verdict]
  const scored = r.verdict === 'match' || r.verdict === 'mismatch'
  const isBaseline = s.baselines[baselineKey(r)] === r.id
  const mixed = (r.upstreams?.length ?? 0) > 1
  const disabled = !!read(busy) || !!s.job || !selection(s).ready
  const missing = 3 - r.valid
  const fill = (r.verdict === 'cancelled' || r.verdict === 'insufficient') && missing > 0 && r.valid > 0
  const soft = r.verdict !== 'match'
  const details = [
    ...(selection(s).id !== (r.route?.id ?? null) || !current ? [{ label: '线路', value: r.route?.name ?? '未知' }] : []),
    { label: '实际上游', value: r.upstreams ? r.upstreams.map(u => u.name).join('、') : '无法读取', tone: mixed ? 'warning' as Tone : undefined },
    ...(r.reportedModels.length ? [{ label: '上游自报模型', value: r.reportedModels.join('、'), code: true }] : []),
    { label: '推理强度', value: r.effort },
    ...(r.bank ? [{ label: '参考库', value: r.bank.slice(0, 10) }] : [])
  ]
  return <Box gap="sm" minWidth={0}>
    <Box background={soft ? 'muted' : v.tone} border={v.tone === 'neutral' ? true : v.tone} radius="md" padding="md" gap="sm" minWidth={0}>
      <Row justify="between" align="center" gap="sm">
        <Badge tone={v.tone}>{v.label}</Badge>
        <Text size="sm" muted>{current ? '本次结果 · ' : ''}<RelativeTime at={r.at} /></Text>
      </Row>
      <Box gap="xs" minWidth={0}>
        <Heading level={2}>{h.title}</Heading>
        <Text>{h.body}</Text>
      </Box>
      {mixed && <Callout tone="warning" icon="warning"><Text size="sm">检测期间线路切换，样本来自 {r.upstreams!.length} 个上游，结果不可靠。</Text></Callout>}
      {r.verdict === 'route_error' && r.note && <Collapsible title="错误详情" description={r.note.length > 40 ? r.note.slice(0, 40) + '…' : r.note}>
        <CodeView label="错误详情" code={r.note} wrap maxHeight="sm" />
      </Collapsible>}
      {(scored || r.verdict === 'insufficient') && <Grid columns={3} gap="sm">
        <Stat label="匹配强度" value={r.strength ? STRENGTH[r.strength] : '—'} tone={r.strength ? STRENGTH_TONE[r.strength] : undefined}
          hint={r.probability !== null ? (r.probability * 100).toFixed(1) + '%' : '无概率'} />
        <Stat label="有效样本" value={r.valid + ' / ' + r.total} hint={r.valid >= 3 ? '已齐' : '缺 ' + missing + ' 个'} />
        <Stat label="最可能" value={r.topName ?? r.top ?? '—'} hint={r.targetRank ? '目标第 ' + r.targetRank + ' 位' : '目标未上榜'} />
      </Grid>}
      {r.note && r.verdict !== 'route_error' && <Text size="sm" muted>{r.note}</Text>}
      <Row gap="sm" wrap align="center">
        {fill
          ? <Button variant="solid" icon="play" disabled={disabled} onPress={() => start(r.id)}>补齐 {missing} 个样本</Button>
          : <Button variant="solid" icon="refresh" disabled={disabled} onPress={() => start()}>{r.verdict === 'route_error' ? '重新检测' : '换探针复测'}</Button>}
        {scored && <Button variant="outline" icon="star" disabled={isBaseline || !!read(busy)}
          onPress={() => call('baseline', () => plugin.request('fp.baseline', { recordId: r.id }))}>{isBaseline ? '已是基线' : '设为基线'}</Button>}
        <Box grow />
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
    <Collapsible title="详情" description={'实际上游' + (r.reportedModels.length ? ' · 自报模型' : '') + ' · 参考库'}>
      <Box paddingY="sm"><KeyValue label="检测详情" items={details} /></Box>
    </Collapsible>
    {r.candidates.length > 0 && <Collapsible title="候选排名" description={'前 ' + r.candidates.length + ' 名'} defaultOpen={r.verdict === 'mismatch'}>
      <Box gap="xs" paddingY="sm">
        <Table label="候选排名" maxHeight="sm"
          columns={[{ key: 'rank', label: '#', width: 'xs' }, { key: 'name', label: '模型' }, { key: 'score', label: '得分', align: 'end', width: 'xs' }]}
          rows={r.candidates.map((c, i) => ({ key: c.model + i, cells: {
            rank: i + 1, name: c.name + (r.targetRank === i + 1 ? '（目标）' : ''),
            score: c.probability !== null ? (c.probability * 100).toFixed(1) + '%' : c.score.toFixed(3)
          } }))} />
        <Text size="sm" muted>只在参考库收录的模型里比较，不能作为身份证明。</Text>
      </Box>
    </Collapsible>}
    {r.verdict === 'mismatch' && <Collapsible title="可能的原因">
      <Text size="sm" muted>线路把请求转给了其他模型；或参考库还没有收录该模型的新版本。换一组探针复测可以排除偶然性。</Text>
    </Collapsible>}
    <RawAnswers r={r} />
  </Box>
}

function Check({ s }: { s: State }) {
  const last = s.records[0]
  return <Box gap="md" minWidth={0}>
    {s.job ? <Running job={s.job} /> : <TargetCard s={s} />}
    {!s.job && (last ? <Result r={last} s={s} current />
      : <Callout tone="accent" icon="lightbulb" title="还没有检测记录">
        <Text size="sm">选好模型后点「开始检测」，完成时会发通知。</Text>
      </Callout>)}
    <BankCard s={s} />
  </Box>
}

function groupKey(r: RunRecord) { return r.model + ' · ' + r.effort }

function Records({ s }: { s: State }) {
  if (!s.records.length) return <EmptyState icon="file-text" title="还没有检测记录" description="完成一次检测后，这里按模型和推理强度分组，对比各条线路。">
    <Button icon="play" variant="solid" onPress={() => set(tab, 'check')}>去检测</Button>
  </EmptyState>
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
    <Overview s={s} />
    {groups.length > 1 && <Select label="模型与推理强度" value={g} options={groups.map(x => ({ value: x, label: x }))}
      onChange={v => set(group, v)} />}
    <Surface>
      <Row justify="between" align="center"><Text weight="semibold">线路对比</Text><Text size="sm" muted>{g}</Text></Row>
      <Table label="线路对比"
        columns={[{ key: 'route', label: '线路' }, { key: 'n', label: '次数', align: 'end', width: 'xs' }, { key: 'top', label: '最可能', hideBelow: 'sm' }, { key: 'v', label: '结论' }]}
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
      <Row justify="between" align="center"><Text weight="semibold">全部记录</Text><Text size="sm" muted>点选查看详情</Text></Row>
      <Table label="全部记录" maxHeight="md" selectionMode="single" selected={chosen ? [chosen.id] : []}
        onSelectionChange={({ keys }) => set(picked, keys[0] ?? null)}
        columns={[{ key: 'at', label: '时间', width: 'sm' }, { key: 'route', label: '线路' }, { key: 'v', label: '结论' }]}
        rows={s.records.map(r => ({ key: r.id, cells: {
          at: { type: 'relative', at: r.at, format: 'short' },
          route: (baselineIds.has(r.id) ? '★ ' : '') + (r.route?.name ?? '未知'),
          v: VERDICT[r.verdict].label + (r.verdict === 'mismatch' && r.top ? ' · ' + (r.topName ?? r.top) : '')
        } }))} />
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
