import {
  Box, Button, Callout, EmptyState, Input, RadioGroup, Row, Select, Stack, Switch, Tab, Tabs, Text, read, set
} from 'orca'
import type { Config } from './protocol'
import {
  busy, changeSetting, confirmation, customLimitDraft, customLimitOpen, parseLimitDraft,
  preferences, presetLimits, problem, refresh, section, selectTab, setup, snapshot
} from './panel-state'
import { Inbox } from './panel-inbox'
import { Sessions } from './panel-sessions'
import { History } from './panel-history'
import { ScopePicker, type Props } from './panel-scope'
import { Header, Placeholder, RetryPreview, Stage, Surface } from './panel-layout'
import { ConfirmAction } from './panel-confirm'

export { setup }

const delayOptions: { value: Config['delay']; label: string }[] = [
  { value: 'backoff', label: '逐次延长' },
  { value: '15', label: '固定 15 秒' },
  { value: '30', label: '固定 30 秒' },
  { value: '60', label: '固定 1 分钟' },
  { value: '180', label: '固定 3 分钟' }
]
const modes = [
  { value: 'retry', label: '自动重试' },
  { value: 'notify', label: '仅提醒' }
]

function limitOptions(current: number) {
  const custom = !presetLimits.includes(current)
  return [
    ...presetLimits.map(n => ({ value: String(n), label: n === 0 ? '无限重试' : n + ' 次' })),
    { value: 'custom', label: custom ? '自定义（' + current + ' 次）' : '自定义…' }
  ]
}

function Settings({ data, disabled }: Props) {
  const c = data.config
  const retry = c.mode === 'retry'
  const custom = read(customLimitOpen) || !presetLimits.includes(c.limit)
  const draft = read(customLimitDraft)
  const parsed = parseLimitDraft(draft)
  const selectValue = read(customLimitOpen) || !presetLimits.includes(c.limit) ? 'custom' : String(c.limit)
  const applyCustom = () => {
    if (parsed === null) return
    if (presetLimits.includes(parsed)) {
      set(customLimitOpen, false)
      set(customLimitDraft, '')
    }
    if (parsed !== c.limit) return changeSetting({ key: 'limit', value: parsed })
  }
  return <Box gap="lg" grow minWidth={0}>
    <Surface><ScopePicker data={data} disabled={disabled} manage /></Surface>
    <Surface>
      <Stack gap="sm">
        <RadioGroup label="中断处理方式" orientation="horizontal" options={modes} value={c.mode}
          disabled={disabled} onChange={value => {
            if (value === 'retry' || value === 'notify') return changeSetting({ key: 'mode', value })
          }} />
        <Text size="sm" muted>{retry
          ? c.limit === 0
            ? '在原会话持续发送「继续」；遇到用户停止、等待确认或额度不足时停下提醒。'
            : '在原会话发送「继续」，达到上限后只提醒。'
          : '中断时只提醒，不自动发送消息。'}</Text>
      </Stack>
      <Box direction="row" wrap gap="sm">
        <Box width={128} minWidth={0} grow>
          <Select label="重试上限" value={selectValue} options={limitOptions(c.limit)} disabled={disabled || !retry}
            onChange={value => {
              if (value === 'custom') {
                set(customLimitOpen, true)
                set(customLimitDraft, c.limit > 0 ? String(c.limit) : '10')
                return
              }
              set(customLimitOpen, false)
              set(customLimitDraft, '')
              return changeSetting({ key: 'limit', value: Number(value) })
            }} />
        </Box>
        <Box width={128} minWidth={0} grow>
          <Select label="重试间隔" value={c.delay} options={delayOptions} disabled={disabled || !retry}
            onChange={value => {
              const option = delayOptions.find(o => o.value === value)
              if (option) return changeSetting({ key: 'delay', value: option.value })
            }} />
        </Box>
      </Box>
      {custom && <Row gap="sm" align="end">
        <Box grow minWidth={0}>
          <Input label="自定义次数（1～999，0 为无限）" value={draft} maxLength={6}
            placeholder="输入 1～999，0 为无限" invalid={!!draft.trim() && parsed === null}
            disabled={disabled || !retry}
            onChange={value => set(customLimitDraft, value)}
            onSubmit={applyCustom} />
        </Box>
        <Button variant="outline" disabled={disabled || !retry || parsed === null || parsed === c.limit}
          onPress={applyCustom}>应用</Button>
      </Row>}
      <RetryPreview data={data} />
    </Surface>
    <Surface>
      <Switch label="桌面通知" checked={c.notify} disabled={disabled}
        onChange={value => changeSetting({ key: 'notify', value })} />
      <Text size="sm" muted>{c.notify ? '需要手动处理时发送，不包含聊天内容。' : '通知已关闭，仍可在「动态」中查看。'}</Text>
    </Surface>
    <Box grow justify="end" gap="sm">
      <Text size="sm" muted>设置自动保存。暂停监测或更改策略会取消等待中的重试。</Text>
    </Box>
  </Box>
}

function Activity({ data, disabled }: Props) {
  const current = read(section)
  const attention = data.rows.filter(r => r.phase === 'attention').length
  return <Box gap="md" grow minWidth={0}>
    <Tabs label="会话监测视图" value={current} onChange={selectTab}>
      <Tab value="inbox" icon="activity" label={attention ? '动态 ' + attention : '动态'} />
      <Tab value="sessions" icon="agent" label="会话" />
      <Tab value="history" icon="file-text" label="记录" />
    </Tabs>
    <ConfirmAction />
    {current === 'inbox' ? <Inbox data={data} disabled={disabled} />
      : current === 'sessions' ? <Sessions data={data} disabled={disabled} />
      : <History data={data} disabled={disabled} />}
  </Box>
}

export default function Panel() {
  const data = read(snapshot)
  const error = read(problem)
  const status = read(busy)
  if (!data) return error
    ? <Stage><EmptyState icon="error" title="无法读取监测状态" description={error}>
        <Button icon="refresh" onPress={refresh}>重新加载</Button>
      </EmptyState></Stage>
    : <Placeholder label="正在读取监测状态" />
  const disabled = !!(status || data.warning || error || read(confirmation))
  const settings = read(preferences)
  return <Box gap="md" minWidth={0} minHeight="100%">
    <Header data={data} disabled={disabled} />
    {!!data.warning && <Callout icon="error" tone="danger" title="监测不可用"><Text>{data.warning}</Text></Callout>}
    {!!error && !data.warning && <Callout tone="warning" icon="warning">
      <Text>{error}</Text>
      <Button icon="refresh" variant="outline" onPress={refresh}>刷新核对</Button>
    </Callout>}
    {data.capacity && !data.warning && <Callout tone="warning" icon="warning" title="恢复队列已满">
      <Text>处理现有任务后，才能接收其他会话的新中断。</Text>
    </Callout>}
    {settings && <ConfirmAction />}
    {settings ? <Settings data={data} disabled={disabled} /> : <Activity data={data} disabled={disabled} />}
  </Box>
}
