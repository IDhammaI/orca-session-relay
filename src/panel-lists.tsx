import {
  Box, Button, Checkbox, EmptyState, Input, List, ListItem, RelativeTime, Row,
  Spinner, Stack, Text, read, set, type OrcaNode, type Tone
} from 'orca'
import type { Chat, Entry, Phase, Row as Task } from './protocol'
import { act, askClear, catalog, directoryState, loadChats, page, listedOnly, query, search, selectTab } from './panel-state'
import { Placeholder, Plan, Stage, Surface } from './panel-layout'
import { ScopePicker, membershipButton, type Props } from './panel-scope'
import { inScope, maxList } from './policy'

const phases: Record<Phase, { name: string; tone: Tone; priority: number }> = {
  attention: { name: '需要处理', tone: 'warning', priority: 0 },
  scheduled: { name: '等待重试', tone: 'accent', priority: 1 },
  sending: { name: '发送中', tone: 'accent', priority: 2 },
  accepted: { name: '已接收', tone: 'neutral', priority: 3 },
  running: { name: '运行中', tone: 'neutral', priority: 4 },
  resolved: { name: '已完成', tone: 'success', priority: 5 },
  skipped: { name: '已跳过', tone: 'neutral', priority: 6 }
}

function match(item: Chat | Entry) {
  const q = read(query).trim().toLocaleLowerCase()
  if (!q) return true
  const fields = [item.title, item.project, item.agent, item.id]
  if ('phase' in item) fields.push(item.reason, phases[item.phase].name)
  return fields.some(field => field.toLocaleLowerCase().includes(q))
}

function Search({ history = false }) {
  return <Input key={history ? 'record-search' : 'chat-search'} type="search"
    label={history ? '搜索记录' : '搜索会话'} labelHidden maxLength={120}
    placeholder={history ? '搜索会话、项目或原因' : '搜索会话、项目或助手'}
    value={read(query)} onChange={search} />
}

function NoMatch({ title }: { title: string }) {
  return <EmptyState icon="search" title={title}>
    <Button variant="outline" onPress={() => search('')}>清除搜索</Button>
  </EmptyState>
}

// 固定单页节点上限，避免长标题和几百个会话超过 Orca 面板的数据限制。
const pageSize = 15
function Results<T extends Chat>({ rows, label, render }: {
  rows: T[]; label: string; render: (row: T, index: number) => OrcaNode
}) {
  const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1)
  const index = Math.min(last, read(page))
  const start = index * pageSize
  return <Stack gap="sm">
    {last > 0 && <Row justify="between" align="center" gap="xs" wrap>
      <Button size="sm" variant="ghost" disabled={!index} onPress={() => set(page, index - 1)}>上一页</Button>
      <Text muted size="sm">{index + 1} / {last + 1} · 共 {rows.length} 条</Text>
      <Button size="sm" variant="ghost" disabled={index === last} onPress={() => set(page, index + 1)}>下一页</Button>
    </Row>}
    <List label={label}>{rows.slice(start, start + pageSize).map(render)}</List>
  </Stack>
}

function identity(chat: Chat, all: Chat[]) {
  const same = all.filter(c => c.title === chat.title && c.id !== chat.id)
  if (!same.length) return ''
  for (const length of [6, 12, 36]) {
    const suffix = chat.id.slice(-length)
    if (same.every(c => !c.id.endsWith(suffix))) return '#' + suffix
  }
  return ''
}

function Identity({ chat, all }: { chat: Chat; all: Chat[] }) {
  const tag = identity(chat, all)
  return <Box gap="none" grow minWidth={0}>
    <Text weight="medium" truncate>{chat.title}</Text>
    <Text muted size="sm" truncate>{[tag, chat.agent, chat.project].filter(Boolean).join(' · ')}</Text>
  </Box>
}

function taskButton(task: Task, props: Props) {
  const cancel = task.phase === 'scheduled'
  if (!cancel && task.phase !== 'attention') return task.phase === 'sending' ? null : membershipButton(task, props)
  const label = cancel ? '取消重试' : '标为已处理'
  return <Button key={'task-' + task.token} size="sm" variant="outline" disabled={props.disabled}
    tooltip={label + ' · ' + task.title + ' · ' + task.id}
    onPress={() => act({ id: task.id, token: task.token, op: cancel ? 'cancel' : 'dismiss' })}>{label}</Button>
}

function EventLine({ item, active = false }: { item: Entry; active?: boolean }) {
  const { phase, at, count, reason } = item
  const info = phases[phase]
  const scheduled = phase === 'scheduled'
  const label = scheduled ? (active ? '第 ' + (count + 1) + ' 次重试' : '已安排重试') : info.name
  const detail = phase === 'running' && count ? '第 ' + count + ' 次重试已开始'
    : phase === 'accepted' ? '等待原会话响应'
    : phase === 'resolved' || phase === 'running' || phase === 'sending' ? '' : reason
  return <Stack gap="xs">
    <Row align="center" justify="between" gap="xs" wrap>
      <Text tone={info.tone} weight="medium" size="sm">{label}</Text>
      {active && scheduled && 'due' in item && typeof item.due === 'number'
        ? <Text size="sm">计划 <RelativeTime at={item.due} format="long" /></Text>
        : <RelativeTime at={at} format="short" muted />}
    </Row>
    {detail && <Text size="sm">{detail}</Text>}
  </Stack>
}

function record(item: Entry, all: Entry[], index: number) {
  return <ListItem key={item.id + '-' + item.at + '-' + index}>
    <Box gap="sm" minWidth={0} grow>
      <Identity chat={item} all={all} />
      <EventLine item={item} />
    </Box>
  </ListItem>
}

export function Inbox(props: Props) {
  const { data } = props
  const { rows, history, config } = data
  if (rows.length) {
    const ordered = [...rows].sort((a, b) => phases[a.phase].priority - phases[b.phase].priority || b.at - a.at)
    return <Results rows={ordered} label="当前任务" render={task =>
      <ListItem key={task.id}>
        <Box gap="sm" grow minWidth={0}>
          <Row align="center" justify="between" gap="sm">
            <Identity chat={task} all={rows} />
            {taskButton(task, props)}
          </Row>
          <EventLine item={task} active />
        </Box>
      </ListItem>} />
  }
  if (data.warning) return null
  const unselected = config.scope === 'selected' && !data.selected.length
  return <Box gap="lg" grow minWidth={0}>
    <Stage>
      {unselected ? <EmptyState icon="agent" title="还没选择会话" description="选中后才会监测，新聊天不会自动加入。">
        <Button variant="outline" disabled={props.disabled} onPress={() => selectTab('sessions')}>选择会话</Button>
      </EmptyState> : config.enabled
        ? <EmptyState icon="check" title="暂无恢复任务" description="中断后可在这里查看进度或处理提醒。" />
        : <EmptyState icon="pause" title="监测已暂停" description="开启上方的「会话监测」后，才会处理新的中断。" />}
    </Stage>
    {history.length > 0 && <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="medium">最近活动</Text>
        <Button variant="ghost" size="sm" onPress={() => selectTab('history')}>查看记录</Button>
      </Row>
      <List label="最近活动">{history.slice(0, 3).map((item, index) => record(item, history, index))}</List>
    </Stack>}
    <Plan {...props} />
  </Box>
}

export function Sessions(props: Props) {
  const { data } = props
  const result = read(catalog)
  const selected = data.config.scope === 'selected'
  const listed = new Set(selected ? data.selected : data.muted)
  const state = read(directoryState)
  const offline = state === 'failed'
  const loading = state === 'loading'
  const scope = <Surface><ScopePicker {...props} /></Surface>
  const issue = offline && <EmptyState title="无法读取本机会话" icon="error"
      description={result ? '保留了上次读取的列表，请重试以获取最新会话。'
        : listed.size ? '仅显示已保存的名单。' : '请确认 Orca CLI 可用。'}>
    <Button icon="refresh" onPress={loadChats}>重试</Button>
  </EmptyState>
  if (!result && (!offline || !listed.size)) return <Stack gap="md">
    {scope}
    {issue || <Placeholder label="正在读取本机会话" />}
  </Stack>
  const chats = result?.chats ?? []
  const present = new Set(chats.map(chat => chat.id))
  const missing = [...listed].filter(id => !present.has(id)).map(id => ({
    id, title: '未列出的会话 · ' + id.slice(-8), agent: '', project: '本机'
  }))
  const pool = [...chats, ...missing]
  const filtered = read(listedOnly)
  const found = pool.filter(chat => (!filtered || listed.has(chat.id)) && match(chat))
  return <Stack gap="sm">
    {scope}
    {issue}
    <Search />
    <Row align="center" justify="between" gap="xs" wrap>
      <Checkbox label={(selected ? '仅看已选 · ' : '仅已暂停 · ') + listed.size} checked={filtered}
        onChange={value => { set(listedOnly, value); set(page, 0) }} />
      {loading ? <Spinner label="正在刷新列表" /> : <Text muted size="sm">{found.length} 个会话</Text>}
    </Row>
    {result?.truncated && <Text size="sm" muted>仅显示最近的部分聊天和当前名单。</Text>}
    {listed.size >= maxList && <Text size="sm" tone="warning">名单已满，请先移出其他会话。</Text>}
    {found.length ? <Results rows={found} label="本机会话" render={chat =>
      <ListItem key={chat.id}>
        <Box gap="xs" grow minWidth={0}>
          <Identity chat={chat} all={pool} />
          <Row align="center" justify="between" gap="xs" wrap>
            <Text size="sm" muted>{!inScope(data.config.scope, data, chat.id)
              ? selected ? '未选择' : '已暂停'
              : data.config.enabled && !data.warning ? '监测中' : selected ? '已选 · 监测关闭' : '监测未开启'}</Text>
            {membershipButton(chat, props)}
          </Row>
        </Box>
      </ListItem>} />
      : read(query).trim() ? <NoMatch title="没有匹配的会话" />
      : <EmptyState icon="agent" title={filtered ? selected ? '还没选择会话' : '没有暂停的会话' : '未找到本机聊天'} />}
  </Stack>
}

export function History({ data, disabled }: Props) {
  if (!data.history.length) return <Box grow gap="lg" minWidth={0}>
    <Stage>
      <EmptyState icon="file-text" title="暂无恢复记录" description="重试、提醒和处理结果会按时间倒序显示在这里。">
        <Button variant="outline" icon="activity" onPress={() => selectTab('inbox')}>查看动态</Button>
      </EmptyState>
    </Stage>
    <Surface tint="muted">
      <Text weight="medium">本机记录</Text>
      <Text size="sm" muted>只保留最近 80 条。记录包含会话标题和处理结果，不保存消息正文。</Text>
    </Surface>
  </Box>
  const found = data.history.filter(match)
  return <Stack gap="sm">
    <Search history />
    <Row align="center" justify="between" gap="xs" wrap>
      <Text muted size="sm">{read(query).trim() ? '匹配 ' + found.length + ' / ' : '共 '}{data.history.length} 条</Text>
      <Button variant="ghost" size="sm" disabled={disabled} onPress={askClear}>清空记录</Button>
    </Row>
    {found.length ? <Results rows={found} label="恢复记录" render={(item, index) => record(item, data.history, index)} />
      : <NoMatch title="没有匹配的记录" />}
  </Stack>
}
