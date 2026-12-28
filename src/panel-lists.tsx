import { Box, Button, EmptyState, Input, List, Row, Stack, Text, read, set, type OrcaNode } from 'orca'
import type { Chat, Entry } from './protocol'
import { phaseNames } from './history'
import { expanded, page, query, search } from './panel-state'

export function match(item: Chat | Entry) {
  const q = read(query).trim().toLocaleLowerCase()
  if (!q) return true
  const fields = [item.title, item.project, item.agent, item.id]
  if ('phase' in item) fields.push(item.reason, phaseNames[item.phase])
  return fields.some(field => field.toLocaleLowerCase().includes(q))
}

export function Search({ history = false }) {
  return <Input key={history ? 'record-search' : 'chat-search'} type="search"
    label={history ? '搜索记录' : '搜索会话'} labelHidden maxLength={120}
    placeholder={history ? '搜索会话、项目或原因' : '搜索会话、项目或助手'}
    value={read(query)} onChange={search} />
}

export function NoMatch({ title }: { title: string }) {
  return <EmptyState icon="search" title={title}>
    <Button variant="outline" onPress={() => search('')}>清除搜索</Button>
  </EmptyState>
}

// 控制单屏节点和数据总量。列表较短时不显示翻页工具，搜索始终覆盖全部数据。
export function Results<T>({ rows, label, render, size = 40 }: {
  rows: T[]; label: string; render: (row: T) => OrcaNode; size?: number
}) {
  const last = Math.max(0, Math.ceil(rows.length / size) - 1)
  const index = Math.min(last, read(page))
  const start = index * size
  function move(next: number) {
    set(expanded, '')
    set(page, next)
  }
  return <Stack gap="xs">
    {last > 0 && <Row justify="between" align="center" gap="xs">
      <Button size="sm" variant="ghost" disabled={!index} onPress={() => move(index - 1)}>上一页</Button>
      <Text muted size="sm">{start + 1}–{Math.min(rows.length, start + size)} / {rows.length}</Text>
      <Button size="sm" variant="ghost" disabled={index === last} onPress={() => move(index + 1)}>下一页</Button>
    </Row>}
    <List label={label}>{rows.slice(start, start + size).map(render)}</List>
  </Stack>
}

export function identity(chat: Chat, all: Chat[]) {
  const same = all.filter(c => c.title === chat.title && c.id !== chat.id)
  if (!same.length) return ''
  for (const length of [6, 12, 36]) {
    const suffix = chat.id.slice(-length)
    if (same.every(c => !c.id.endsWith(suffix))) return '#' + suffix
  }
  return ''
}

export function meta(chat: Chat, all: Chat[]) {
  return [identity(chat, all), chat.agent, chat.project].filter(Boolean).join(' · ')
}

export function Identity({ chat, all }: { chat: Chat; all: Chat[] }) {
  return <Box gap="none" grow minWidth={0}>
    <Text weight="medium" truncate>{chat.title}</Text>
    <Text muted size="sm" truncate>{meta(chat, all)}</Text>
  </Box>
}
