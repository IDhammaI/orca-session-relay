import {
  Box, Button, EmptyState, IconButton, List, ListItem, RelativeTime, Row, Select, Separator,
  Stack, Text, read, set, type Tone
} from 'orca'
import type { Entry } from './protocol'
import { episodes, outcomes, phaseNames, type Episode, type Outcome } from './history'
import {
  askClear, expanded, historyFilter, query, search, selectTab, toggleDetails
} from './panel-state'
import { Stage, Surface } from './panel-layout'
import { NoMatch, Results, Search, identity, match, meta } from './panel-lists'
import type { Props } from './panel-scope'

const tones: Record<Outcome, Tone> = {
  active: 'accent', resolved: 'success', skipped: 'neutral', attention: 'warning', archived: 'neutral'
}

function stamp(at: number) {
  const time = new Date(at)
  return [time.getHours(), time.getMinutes(), time.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

function Process({ group, all }: { group: Episode; all: Entry[] }) {
  return <Box gap="sm" minWidth={0} padding="sm" radius="sm" background="muted">
    <Text weight="medium">{group.latest.title}</Text>
    <Text size="sm" muted>{meta(group.latest, all)}</Text>
    <Text size="sm" muted>{new Date(group.latest.at).toLocaleDateString()} · {group.events.length} 条事件</Text>
    <Separator />
    {group.events.map((e, i) => <Box key={String(i)} direction="row" gap="sm" align="start" minWidth={0}>
      <Box shrink={false}><Text size="sm" muted>{stamp(e.at)}</Text></Box>
      <Box grow minWidth={0} gap="none">
        <Text size="sm" weight="medium">{phaseNames[e.phase]}</Text>
        <Text size="sm">{e.reason}</Text>
      </Box>
    </Box>)}
  </Box>
}

function record(group: Episode, all: Entry[]) {
  const { key, latest, outcome, attempts, reason } = group
  const open = read(expanded) === key
  const tag = identity(latest, all)
  return <ListItem key={key}>
    <Box gap="sm" minWidth={0} grow>
      <Box direction="row" gap="xs" minWidth={0} align="center">
        <Box grow minWidth={0} gap="xs">
          <Box direction="row" gap="sm" justify="between" align="center">
            <Text truncate weight="medium">{tag ? tag + ' · ' + latest.title : latest.title}</Text>
            <Box shrink={false}><RelativeTime at={latest.at} format="short" muted /></Box>
          </Box>
          <Text size="sm" muted truncate>
            <Text tone={tones[outcome]} weight="medium">{outcomes[outcome]}</Text>
            {' · ' + (attempts ? '重试 ' + attempts + ' 次' : '未重试') + ' · ' + reason}
          </Text>
        </Box>
        <IconButton icon={open ? 'collapse' : 'expand'} size="sm" variant="ghost"
          label={(open ? '收起' : '展开') + '过程 · ' + latest.title}
          tooltip={latest.title + ' · ' + group.events.length + ' 条事件'} onPress={() => toggleDetails(key)} />
      </Box>
      {open && <Process group={group} all={all} />}
    </Box>
  </ListItem>
}

export function Recent({ data }: Pick<Props, 'data'>) {
  const groups = episodes(data.history, data.rows).filter(g => g.outcome !== 'attention' && g.outcome !== 'active')
  return <Box gap="xs" minWidth={0}>
    <Row justify="between" align="center">
      <Text weight="semibold">最近活动</Text>
      <Button variant="ghost" size="sm" onPress={() => selectTab('history')}>查看记录</Button>
    </Row>
    {groups.length
      ? <List label="最近活动">{groups.slice(0, 3).map(g => record(g, data.history))}</List>
      : <Text size="sm" muted>暂无已结束的恢复任务。</Text>}
  </Box>
}

export function History({ data, disabled }: Props) {
  if (!data.history.length) return <Box grow gap="lg" minWidth={0}>
    <Stage>
      <EmptyState icon="file-text" title="暂无恢复记录" description="每次恢复的原因、过程和结果会显示在这里。">
        <Button variant="outline" icon="activity" onPress={() => selectTab('inbox')}>查看动态</Button>
      </EmptyState>
    </Stage>
    <Surface tint="muted">
      <Text weight="medium">本机记录</Text>
      <Text size="sm" muted>只保留最近 80 条事件。记录包含会话标题和处理结果，不保存消息正文。</Text>
    </Surface>
  </Box>
  const groups = episodes(data.history, data.rows)
  const filter = read(historyFilter)
  const q = read(query).trim()
  const matches = groups.filter(g => outcomes[g.outcome].includes(q) || g.events.some(match))
  const found = filter === 'all' ? matches : matches.filter(g => g.outcome === filter)
  const options = [
    { value: 'all', label: '全部结果' },
    ...(Object.keys(outcomes) as Outcome[])
      .filter(value => value !== 'archived' || filter === value || groups.some(g => g.outcome === value))
      .map(value => ({ value, label: outcomes[value] }))
  ]
  function changeFilter(value: string) {
    if (!options.some(o => value === o.value)) return
    set(historyFilter, value as 'all' | Outcome)
    search(read(query))
  }
  return <Stack gap="sm">
    <Box direction="row" gap="sm" wrap>
      <Box minWidth={0} grow width={158}><Search history /></Box>
      <Box width={110} minWidth={0}><Select label="筛选结果" labelHidden
        options={options} value={filter} onChange={changeFilter} /></Box>
    </Box>
    <Row align="center" justify="between" gap="xs" wrap>
      <Text muted size="sm">{found.length} 次恢复 · {found.reduce((sum, g) => sum + g.events.length, 0)} 条事件</Text>
      <Button variant="ghost" size="sm" disabled={disabled} onPress={askClear}>清空记录</Button>
    </Row>
    {found.length ? <Results rows={found} label="恢复记录" render={g => record(g, data.history)} />
      : q ? <NoMatch title="没有匹配的记录" />
      : <EmptyState icon="filter" title="没有此类记录">
          <Button variant="outline" onPress={() => changeFilter('all')}>查看全部</Button>
        </EmptyState>}
  </Stack>
}
