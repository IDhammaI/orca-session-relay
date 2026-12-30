import { Box, Button, Callout, Row, Stack, Text, read, set } from 'orca'
import { confirm, confirmation, snapshot } from './panel-state'
import { Surface } from './panel-layout'

// 确认留在发起操作的视图内，切页或收到冲突的状态更新时撤销意图。
export function ConfirmAction() {
  const pending = read(confirmation)
  const state = read(snapshot)
  if (!pending || !state) return null
  const clear = pending.kind === 'clear'
  const switching = !clear && pending.change.key === 'scope'
  const retry = !clear && (pending.change.key === 'mode' || pending.original.mode === 'retry')
  const next = !clear && pending.change.key === 'scope' ? pending.change.value : state.config.scope
  const detail = next === 'selected'
    ? state.selected.length ? '只监测已选的 ' + state.selected.length + ' 个会话。新聊天不会自动加入。'
      : '名单为空，选择会话前不会监测任何聊天。'
    : '包含所有本机聊天和新聊天，已排除 ' + state.muted.length + ' 个会话。'
  const waiting = state.rows.filter(r => r.phase === 'scheduled').length
  const action = switching ? '切换范围' : clear ? '确认清空' : retry ? '开启重试' : '开启提醒'
  const title = switching ? next === 'selected' ? '改为仅监测所选会话？' : '改为监测全部会话？'
    : clear ? '清空全部记录？' : retry ? '开启自动重试？' : '开启中断提醒？'
  return <Surface>
    <Stack gap="sm">
      <Text weight="semibold" tone={clear ? 'danger' : 'neutral'}>{title}</Text>
      {clear
        ? <Text>将删除点击清空时的全部 {pending.count} 条事件，包括搜索和筛选范围外的记录。之后的新记录、当前任务和名单会保留。此操作无法撤销。</Text>
        : <Stack gap="sm">
            <Text>{detail}</Text>
            {switching ? <Box gap="xs">
              <Text size="sm" muted>两份名单分别保存，切换后只使用对应的名单。</Text>
              {!!waiting && <Text tone="warning" size="sm">将取消 {waiting} 个等待中的重试。</Text>}
            </Box>
              : retry ? <Callout tone="warning" icon="warning" title="请先暂停其他自动恢复工具">
                  <Text>{pending.original.limit === 0
                    ? '临时故障时只向原会话发送「继续」，不限重试次数。'
                    : '临时故障时只向原会话发送「继续」，最多 ' + pending.original.limit + ' 次。'}</Text>
                </Callout>
              : <Text size="sm" muted>中断后只提醒，不向会话发送消息。</Text>}
          </Stack>}
    </Stack>
    <Row justify="end" gap="sm" wrap>
      <Button variant="outline" onPress={() => set(confirmation, null)}>取消</Button>
      <Button variant="solid" tone={clear ? 'danger' : 'accent'} onPress={() => confirm(pending)}>{action}</Button>
    </Row>
  </Surface>
}
