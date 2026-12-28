import {
  Badge, Box, Button, Heading, IconButton, RelativeTime, Row, Separator,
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
  if (c.delay !== 'backoff' || c.limit === 1) return <Box background="muted" padding="md" radius="sm">
    <Text weight="semibold">{c.limit === 1 ? '等待 ' + timeLabel(data.delays[0]) + '后重试 1 次'
      : '每次等待 ' + timeLabel(data.delays[0]) + ' · 最多重试 ' + c.limit + ' 次'}</Text>
  </Box>
  return <Box direction="row" wrap gap="xs">
    {data.delays.map((delay, i) => <Box key={String(i)} gap="xs" grow width={48} minWidth={0}
      background="muted" radius="sm" paddingY="md" align="center">
      <Text size="sm" muted>第 {i + 1} 次</Text>
      <Text weight="semibold">{timeLabel(delay)}</Text>
    </Box>)}
  </Box>
}

export function Plan({ data, disabled }: Props) {
  const c = data.config
  const retry = c.mode === 'retry'
  return <Surface>
    <Row align="center" justify="between" gap="sm" wrap>
      <Text weight="semibold">{retry ? '原会话重试' : '中断提醒'}</Text>
      <Button variant="ghost" size="sm" icon="edit" disabled={disabled}
        onPress={() => showSettings(true)}>调整策略</Button>
    </Row>
    {retry && <RetryPreview data={data} />}
    <Text size="sm" muted>{retry
      ? '仅在新的临时故障后发送「继续」，达到上限后只提醒。'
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
  if (data.rows.some(r => r.phase === 'attention')) return ['待处理', 'warning']
  return data.config.mode === 'retry' ? ['监测中', 'success'] : ['仅提醒', 'accent']
}

export function Header({ data, disabled }: Props) {
  const settings = read(preferences)
  const [state, tone] = status(data)
  const c = data.config
  const live = read(busy)
  const note = read(feedback)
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
      <Switch label="会话监测" checked={c.enabled && !data.warning} disabled={disabled}
        onChange={value => changeSetting({ key: 'enabled', value })} />
      {live ? <Spinner label={live === 'read' ? '正在刷新' : '正在保存'} />
        : note && !read(problem) && !data.warning ? <Text size="sm" tone="success">{note}</Text>
        : <Text muted size="sm">状态更新 <RelativeTime at={data.at} format="short" muted /></Text>}
    </Box>
  </Box>
}
