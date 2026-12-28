import {
  Badge, Box, Button, EmptyState, Input, ListItem, RelativeTime, Row, Separator, Text, read
} from 'orca'
import type { Row as Task } from './protocol'
import { phaseNames } from './history'
import { act, expanded, selectTab, toggleDetails } from './panel-state'
import { Plan } from './panel-layout'
import { Identity, Results } from './panel-lists'
import { Recent } from './panel-history'
import { membershipButton, type Props } from './panel-scope'

const priority = ['attention', 'scheduled', 'sending', 'accepted', 'running']

function taskButton(task: Task, disabled: boolean) {
  const cancel = task.phase === 'scheduled'
  if (!cancel && task.phase !== 'attention') return null
  const label = cancel ? '取消重试' : '忽略本次提醒'
  return <Button key={'task-' + task.token} size="sm" variant="outline" disabled={disabled}
    tooltip={cancel ? '只取消此次等待中的重试' : '移除这条提醒，不会更改原会话或暂停监测'}
    onPress={() => act({ id: task.id, token: task.token, op: cancel ? 'cancel' : 'dismiss' })}>{label}</Button>
}

function taskItem(task: Task, props: Props) {
  const { phase, due, reason, at, token, id } = task
  const key = 'task:' + id + ':' + token
  const open = read(expanded) === key
  const attention = phase === 'attention'
  const waiting = phase === 'scheduled'
  const attempts = task.attempts ?? task.count
  const label = waiting ? '等待第 ' + (task.count + 1) + ' 次重试' : phaseNames[phase]
  return <ListItem key={id}>
    <Box grow gap="sm" minWidth={0} paddingY="xs">
      <Row align="center" justify="between" gap="sm" wrap>
        <Badge tone={attention ? 'warning' : 'accent'}>{label}</Badge>
        {waiting ? <Text size="sm">预计 <RelativeTime at={due} format="long" /></Text>
          : <RelativeTime at={at} format="short" muted />}
      </Row>
      <Identity chat={task} all={props.data.rows} />
      <Text>{phase === 'accepted' ? '等待原会话响应' : reason}</Text>
      {attention && <Text size="sm" muted>
        {attempts ? '已尝试 ' + attempts + ' 次。' : ''}忽略只会收起本次提醒，后续监测不变。
      </Text>}
      <Row align="center" gap="sm" wrap>
        <Button variant="ghost" icon={open ? 'collapse' : 'expand'} size="sm"
          onPress={() => toggleDetails(key)}>{open ? '收起详情' : '会话详情'}</Button>
        {taskButton(task, props.disabled)}
      </Row>
      {open && <Box background="muted" radius="sm" padding="sm" gap="sm" minWidth={0}>
        <Text size="sm">在 Orca 左侧栏按项目和标题查找原会话：</Text>
        <Text weight="medium">{task.title}</Text>
        <Text size="sm">{[task.agent, task.project].filter(Boolean).join(' · ')}</Text>
        <Input label="会话 ID" value={id} />
        {phase !== 'sending' && <Row justify="end">{membershipButton(task, props)}</Row>}
      </Box>}
    </Box>
  </ListItem>
}

export function Inbox(props: Props) {
  const { data } = props
  const { rows, config } = data
  if (data.warning && !rows.length) return null
  const unselected = config.scope === 'selected' && !data.selected.length
  const ordered = [...rows].sort((a, b) => priority.indexOf(a.phase) - priority.indexOf(b.phase) || b.at - a.at)
  return <Box gap="lg" minWidth={0}>
    {rows.length ? <Box border background="card" radius="md" padding="xs" minWidth={0}>
      <Results rows={ordered} label="当前任务" size={5} render={task => taskItem(task, props)} />
    </Box> : <Box paddingY="md" minWidth={0}>
      {unselected ? <EmptyState icon="agent" title="还没选择会话" description="选中后才会监测，新聊天不会自动加入。">
        <Button variant="outline" disabled={props.disabled} onPress={() => selectTab('sessions')}>选择会话</Button>
      </EmptyState> : config.enabled
        ? <EmptyState icon="check" title="暂无恢复任务" description="中断后可在这里查看进度或处理提醒。" />
        : <EmptyState icon="pause" title="监测已暂停" description="开启上方的「会话监测」后，才会处理新的中断。" />}
    </Box>}
    <Recent data={data} />
    <Separator />
    <Plan {...props} />
  </Box>
}
