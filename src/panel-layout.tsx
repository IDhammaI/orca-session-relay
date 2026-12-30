import {
  Badge, Box, Button, Heading, IconButton, Row, Separator,
  Skeleton, Spinner, Switch, Text, read, type OrcaNode, type Tone
} from 'orca'
import type { Snapshot } from './protocol'
import { busy, changeSetting, confirmation, feedback, manageChats, preferences, problem, refresh, showSettings } from './panel-state'
import { scopeText, type Props } from './panel-scope'

// 共享原生主题的间距、边框和文字层级。外层负责分区，内层只排一组相关内容。
export function Surface({ children, tint = 'card' }: { children?: OrcaNode; tint?: 'card' | 'muted' }) {
  return <Box background={tint} border radius="md" padding="md" gap="md" minWidth={0} shrink={false}>
    {children}
  </Box>
}

export function Stage({ children }: { children?: OrcaNode }) {
  return <Box grow minHeight={216} minWidth={0} justify="center" align="stretch" gap="sm" paddingY="lg">
    {children}
  </Box>
}

export function Placeholder({ label }: { label: string }) {
  return <Surface>
    <Spinner label={label} />
    {[0, 1, 2, 3].map(n => <Box key={'waiting-' + n} direction="row" align="center" gap="md" paddingY="sm">
      <Box grow minWidth={0}><Skeleton lines={2} /></Box>
      <Box width={72}><Skeleton lines={1} /></Box>
    </Box>)}
  </Surface>
}

function timeLabel(seconds: number) {
  return seconds < 60 ? seconds + ' 秒' : seconds / 60 + ' 分钟'
}

export function RetryPreview({ data }: { data: Snapshot }) {
  const c = data.config
  if (c.mode !== 'retry') return <Text size="sm" muted>切回自动重试后，上限和间隔才会生效。</Text>
  const capText = c.limit === 0 ? '无限重试' : '最多重试 ' + c.limit + ' 次'
  if (c.delay !== 'backoff' || c.limit === 1) return <Box background="muted" padding="md" radius="sm">
    <Text weight="semibold">{c.limit === 1 ? '等待 ' + timeLabel(data.delays[0]) + '后重试 1 次'
      : '每次等待 ' + timeLabel(data.delays[0]) + ' · ' + capText}</Text>
  </Box>
  const capped = c.limit === 0 || c.limit > data.delays.length
  const lastWait = timeLabel(data.delays[data.delays.length - 1])
  return <Box gap="xs" minWidth={0}>
    <Box direction="row" wrap gap="xs">
      {data.delays.map((delay, i) => <Box key={String(i)} gap="xs" grow width={48} minWidth={0}
        background="muted" radius="sm" paddingY="md" align="center">
        <Text size="sm" muted>第 {i + 1} 次</Text>
        <Text weight="semibold">{timeLabel(delay)}</Text>
      </Box>)}
    </Box>
    {capped && <Text size="sm" muted>{'第 ' + (data.delays.length + 1) + ' 次起每次等待 ' + lastWait + ' · ' + capText}</Text>}
  </Box>
}

export function Plan({ data, disabled }: Props) {
  const c = data.config
  const retry = c.mode === 'retry'
  return <Surface>
    <Row align="center" justify="between" gap="sm" wrap>
      <Text weight="semibold">{retry ? '重试策略' : '提醒策略'}</Text>
      <Button variant="ghost" size="sm" icon="edit" disabled={disabled}
        onPress={() => showSettings(true)}>调整策略</Button>
    </Row>
    {retry && <RetryPreview data={data} />}
    <Text size="sm" muted>{retry
      ? c.limit === 0
        ? '遇到新的可重试故障时，在原会话持续发送「继续」；不可重试时转为提醒。'
        : '遇到新的临时故障时，在原会话发送「继续」。达到上限后只提醒。'
      : c.notify ? '仅提醒 · 面板和桌面通知，不自动发送消息。' : '仅提醒 · 仅在面板显示，不自动发送消息。'}</Text>
    {(c.scope === 'all' || data.selected.length > 0) && <Box gap="md">
      <Separator />
      <Row justify="between" align="center" gap="sm" wrap>
        <Text size="sm">监测范围　{scopeText(data)}</Text>
        <Button variant="outline" size="sm" disabled={disabled} onPress={manageChats}>管理名单</Button>
      </Row>
    </Box>}
  </Surface>
}

function status(data: Snapshot): [string, Tone] {
  if (data.warning) return ['不可用', 'danger']
  if (read(problem)) return ['待核对', 'warning']
  if (!data.config.enabled) return ['已暂停', 'neutral']
  if (data.config.scope === 'selected' && !data.selected.length) return ['未选会话', 'warning']
  return data.config.mode === 'retry' ? ['监测中', 'success'] : ['仅提醒', 'accent']
}

export function Header({ data, disabled }: Props) {
  const settings = read(preferences)
  const [state, tone] = status(data)
  const c = data.config
  const live = read(busy)
  const note = read(feedback)
  const summary = [scopeText(data), c.mode === 'retry' ? '自动重试' : '仅提醒'].join(' · ')
  return <Box gap="sm" minWidth={0} shrink={false}>
    <Row align="center" justify="between" gap="sm" wrap>
      <Row align="center" gap="sm">
        <Heading level={1}>{settings ? '恢复设置' : '会话续航'}</Heading>
        <Badge tone={tone}>{state}</Badge>
      </Row>
      <Row gap="xs" align="center">
        <IconButton icon="refresh" label="刷新面板" size="sm" variant="ghost"
          disabled={!!live || !!read(confirmation)} onPress={refresh} />
        <Button icon={settings ? 'close' : 'settings'} variant="ghost" size="sm"
          onPress={() => showSettings(!settings)}>{settings ? '返回' : '设置'}</Button>
      </Row>
    </Row>
    <Box direction="row" align="center" justify="between" gap="sm" wrap>
      <Switch label="会话监测" checked={c.enabled} disabled={disabled}
        onChange={value => changeSetting({ key: 'enabled', value })} />
      {live ? <Spinner label={live === 'read' ? '正在刷新' : '正在保存'} />
        : note && !read(problem) && !data.warning
          ? <Text size="sm">{note}</Text>
          : <Text muted size="sm">{summary}</Text>}
    </Box>
  </Box>
}
