import { Button, Row, Select, Stack, Text } from 'orca'
import type { Action, Chat, Config, Snapshot } from './protocol'
import { maxList } from './policy'
import { act, changeSetting, manageChats } from './panel-state'

export type Props = { data: Snapshot; disabled: boolean }
const options = [
  { value: 'all', label: '全部监测，排除指定会话' },
  { value: 'selected', label: '仅监测所选会话' }
]

export function scopeText(data: Snapshot, scope: Config['scope'] = data.config.scope) {
  if (scope === 'selected') return '已选 ' + data.selected.length + ' 个会话'
  return data.muted.length ? '已排除 ' + data.muted.length + ' 个会话' : '全部会话'
}

export function ScopePicker({ data, disabled, manage }: Props & { manage?: boolean }) {
  const selected = data.config.scope === 'selected'
  return <Stack gap="xs">
    <Select label="监测范围" value={data.config.scope} options={options} disabled={disabled}
      onChange={value => {
        if (value === 'all' || value === 'selected') return changeSetting({ key: 'scope', value })
      }} />
    {manage && <Row justify="between" align="center" gap="sm" wrap>
      <Text size="sm" muted>{scopeText(data)}</Text>
      <Button size="sm" variant="ghost" disabled={disabled} onPress={manageChats}>管理名单</Button>
    </Row>}
    <Text size="sm" muted>{selected
      ? data.selected.length ? '新会话默认不监测。' : '尚未选择会话，当前不监测任何聊天。'
      : '自动包含新会话，已暂停的会话除外。'}</Text>
  </Stack>
}

const buttons = { mute: '暂停监测', unmute: '恢复监测', select: '加入监测', deselect: '移出名单' }
export function membershipButton(chat: Chat, { data, disabled }: Props) {
  const selected = data.config.scope === 'selected'
  const list = selected ? data.selected : data.muted
  const listed = list.includes(chat.id)
  const op: Action['op'] = selected ? listed ? 'deselect' : 'select' : listed ? 'unmute' : 'mute'
  const full = !listed && list.length >= maxList
  return <Button key={op + '-' + chat.id} size="sm" variant="ghost" disabled={disabled || full}
    tooltip={buttons[op] + ' · ' + chat.title + ' · ' + chat.id}
    onPress={() => act({ id: chat.id, op })}>{buttons[op]}</Button>
}
