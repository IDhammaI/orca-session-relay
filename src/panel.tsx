import {
  Box, Button, Callout, EmptyState, Grid, RadioGroup, Select, Separator, Stack, Switch, Tab, Tabs, Text, read
} from 'orca'
import type { Config, Snapshot } from './protocol'
import {
  busy, changeSetting, confirmation, preferences, problem,
  refresh, section, selectTab, setup, snapshot
} from './panel-state'
import { History, Inbox, Sessions } from './panel-lists'
import { ScopePicker, type Props } from './panel-scope'
import { Header, Placeholder, Stage, Surface, timeLabel } from './panel-layout'
import { ConfirmAction } from './panel-confirm'

export { setup }

const delayOptions: { value: Config['delay']; label: string }[] = [
  { value: 'backoff', label: '逐次延长' },
  { value: '15', label: '固定 15 秒' },
  { value: '30', label: '固定 30 秒' },
  { value: '60', label: '固定 1 分钟' },
  { value: '180', label: '固定 3 分钟' }
]
const limits = [1, 2, 3, 4, 5].map(n => ({ value: String(n), label: n + ' 次' }))
const modes = [
  { value: 'retry', label: '自动重试' },
  { value: 'notify', label: '仅提醒' }
]

function intervals(data: Snapshot) {
  const times = data.delays.map(timeLabel)
  return data.config.delay === 'backoff' && times.length > 1
    ? '依次等待 ' + times.join('、') + '。' : '每次重试前等待 ' + times[0] + '。'
}

function Settings({ data, disabled }: Props) {
  const c = data.config
  const retry = c.mode === 'retry'
  return <Stack gap="md">
    <Surface><ScopePicker data={data} disabled={disabled} manage /></Surface>
    <Surface>
      <Stack gap="sm">
        <RadioGroup label="中断处理方式" orientation="horizontal" options={modes} value={c.mode}
          disabled={disabled} onChange={value => {
            if (value === 'retry' || value === 'notify') return changeSetting({ key: 'mode', value })
          }} />
        <Text size="sm" muted>{retry
          ? '在原会话发送「继续」，达到上限后只提醒。'
          : '中断时只提醒，不自动发送消息。'}</Text>
      </Stack>
      <Stack gap="sm">
        <Grid minItemWidth="sm" gap="sm">
          <Select label="重试上限" value={String(c.limit)} options={limits} disabled={disabled || !retry}
            onChange={value => changeSetting({ key: 'limit', value: Number(value) })} />
          <Select label="重试间隔" value={c.delay} options={delayOptions} disabled={disabled || !retry}
            onChange={value => {
              const option = delayOptions.find(o => o.value === value)
              if (option) return changeSetting({ key: 'delay', value: option.value })
            }} />
        </Grid>
        <Text size="sm" muted>{retry ? intervals(data) : '切回自动重试后，上限和间隔才会生效。'}</Text>
      </Stack>
    </Surface>
    <Separator />
    <Stack gap="xs">
      <Switch label="桌面通知" checked={c.notify} disabled={disabled}
        onChange={value => changeSetting({ key: 'notify', value })} />
      <Text size="sm" muted>{c.notify ? '需要手动处理时发送，不包含聊天内容。' : '通知已关闭，仍可在「动态」中查看。'}</Text>
    </Stack>
    <Text size="sm" muted>自动保存。暂停或改策略会取消待重试项。</Text>
  </Stack>
}

function Activity({ data, disabled }: Props) {
  const current = read(section)
  return <Box gap="md" grow minWidth={0}>
    <Tabs label="会话监测视图" value={current} onChange={selectTab}>
      <Tab value="inbox" icon="activity" label={data.rows.length ? '动态 ' + data.rows.length : '动态'} />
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
