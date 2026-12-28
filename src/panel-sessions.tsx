import {
  Box, Button, EmptyState, ListItem, Spinner, Stack, Switch, Tab, Tabs, Text, read, set
} from 'orca'
import { act, catalog, directoryState, listedOnly, loadChats, page, query } from './panel-state'
import { Placeholder } from './panel-layout'
import { ScopePicker, membership, type Props } from './panel-scope'
import { Identity, NoMatch, Results, Search, match } from './panel-lists'
import { maxList } from './policy'

export function Sessions(props: Props) {
  const { data } = props
  const result = read(catalog)
  const selected = data.config.scope === 'selected'
  const listed = new Set(selected ? data.selected : data.muted)
  const state = read(directoryState)
  const offline = state === 'failed'
  const loading = state === 'loading'
  const scope = <ScopePicker {...props} />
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
  const matches = pool.filter(match)
  const saved = matches.filter(chat => listed.has(chat.id))
  const found = filtered ? saved : matches
  return <Stack gap="sm">
    {scope}
    {issue}
    <Search />
    <Tabs label="会话筛选" value={filtered ? 'listed' : 'all'} onChange={value => {
      set(listedOnly, value === 'listed')
      set(page, 0)
    }}>
      <Tab value="all" label={'全部 ' + matches.length} />
      <Tab value="listed" label={(selected ? '已选 ' : '已暂停 ') + saved.length} />
    </Tabs>
    {loading && <Spinner label="正在刷新列表" />}
    {!data.config.enabled && <Text size="sm" muted>监测已暂停。下方开关只调整名单，开启监测后生效。</Text>}
    {result?.truncated && <Text size="sm" muted>仅显示最近的部分聊天和当前名单。</Text>}
    {listed.size >= maxList && <Text size="sm" tone="warning">名单已满，请先移出其他会话。</Text>}
    {found.length ? <Results rows={found} label="本机会话" render={chat => {
      const { op, included, disabled } = membership(chat, props)
      return <ListItem key={chat.id}>
        <Box direction="row" align="center" gap="sm" grow minWidth={0}>
          <Identity chat={chat} all={pool} />
          <Box shrink={false}>
            <Switch key={'scope-' + chat.id} label={data.config.enabled && !data.warning ? '监测' : '纳入'}
              checked={included} disabled={disabled}
              onChange={next => { if (next !== included) return act({ id: chat.id, op }) }} />
          </Box>
        </Box>
      </ListItem>
    }} />
      : read(query).trim() ? <NoMatch title="没有匹配的会话" />
      : <EmptyState icon="agent" title={filtered ? selected ? '还没选择会话' : '没有暂停的会话' : '未找到本机聊天'}>
          {filtered && <Button variant="outline" onPress={() => set(listedOnly, false)}>查看全部</Button>}
        </EmptyState>}
  </Stack>
}
