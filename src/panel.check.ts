import { defineCheck, hostError } from 'orca/testing'
import type { Chat, Phase, Row, Snapshot } from './protocol'
import { defaults, schedule } from './policy'

const now = Date.now()
function sample(n: number, title: string): Chat {
  return {
    id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), title,
    agent: n % 2 ? 'Codex' : 'Claude', project: n % 2 ? '产品站' : '移动端'
  }
}
function task(n: number, title: string, phase: Phase, reason: string): Row {
  return {
    ...sample(n, title), at: now - n * 60_000, phase, reason,
    count: n === 1 ? 3 : 1, token: n, due: phase === 'scheduled' ? now + 12_000 : 0
  }
}

const rows = [
  task(1, '整理季度反馈', 'attention', '服务繁忙，已达重试上限'),
  task(2, '更新导航图标', 'scheduled', '请求超时'),
  task(3, '核对订单状态', 'running', '原会话正在运行')
]
const history = [
  task(4, '整理项目变更', 'resolved', '原会话已完成'),
  task(5, '导出月报', 'skipped', '已取消本次重试'),
  task(6, '适配小屏布局', 'accepted', '已接收，等待原会话响应')
]
const live: Snapshot = {
  config: { ...defaults, enabled: true }, delays: schedule(defaults), history, rows,
  started: now - 600_000, revision: 2, policyId: 'demo', at: now, capacity: false, warning: '', muted: [], selected: []
}
const prefs = { workspace: { 'relay.preferences': true } }
const sessions = { workspace: { 'relay.section': 'sessions' } }
const records = { workspace: { 'relay.section': 'history' } }
const chats = [sample(1, '整理季度反馈'), sample(2, '更新导航图标'), sample(3, '核对订单状态'),
  sample(4, '整理季度反馈'), sample(7, '设计稿'.repeat(32))]

const titles = ['整理季度反馈', '排查订单同步延迟', '搜索栏交互调整', '核对导出结果', '更新帮助中心',
  '补充移动端适配', '设计加载占位', '周报汇总', '商品详情页布局', '对比构建产物']
const directory = Array.from({ length: 39 }, (_, i) =>
  sample(i + 1, titles[i % titles.length] + (i < 10 ? '' : ' · 第 ' + (Math.floor(i / 10) + 1) + ' 期')))
const timeline = [
  task(1, titles[0], 'attention', '服务繁忙，已达重试上限'),
  task(4, titles[3], 'resolved', '原请求已完成'),
  task(4, titles[3], 'running', '原会话正在运行'),
  task(4, titles[3], 'accepted', '已接收，等待原会话响应'),
  { ...task(4, titles[3], 'scheduled', '连接中断'), count: 0 },
  { ...task(5, titles[4], 'skipped', '已忽略本次提醒'), count: 0 },
  { ...task(5, titles[4], 'attention', '请检查登录状态'), count: 0 },
  task(6, titles[5], 'resolved', '原会话已完成'),
  { ...task(6, titles[5], 'scheduled', '请求超时'), count: 0 }
].map((item, i) => ({ ...item, at: now - (i + 1) * 60_000 }))
const single = { ...live, rows: timeline.slice(0, 1), history: timeline }

export default defineCheck({
  inbox: { requests: { 'relay.get': single } },
  directory: { persisted: sessions, requests: {
    'relay.get': { ...single, muted: [directory[2].id, directory[6].id] },
    'relay.sessions': { chats: directory, truncated: false }
  } },
  grouped: { persisted: records, requests: { 'relay.get': single } },
  interrupted: { requests: { 'relay.get': { ...live, rows: [
    { ...task(5, '修订搜索结果的显示规则与辅助功能说明', 'attention', '无法确认故障轮次，未发送'), count: 0 }
  ], history: [] } } },
  first: {},
  watching: { settings: { enabled: true } },
  fixed: { settings: { enabled: true, delay: '180', limit: 5 } },
  unlimited: { persisted: prefs, settings: { enabled: true, delay: '15', limit: 0 } },
  customLimit: { persisted: prefs, settings: { enabled: true, delay: 'backoff', limit: 25 } },
  manual: { settings: { mode: 'notify', notify: false, enabled: true } },
  emptyRecords: { persisted: records, settings: { enabled: true } },
  active: { requests: { 'relay.get': live } },
  settings: { persisted: prefs, settings: { enabled: true } },
  emptySelection: { settings: { enabled: true, scope: 'selected' } },
  selectedSettings: { persisted: prefs, requests: {
    'relay.get': { ...live, config: { ...live.config, scope: 'selected' }, rows: [], selected: [chats[1].id] }
  } },
  selected: { persisted: sessions, requests: {
    'relay.get': { ...live, config: { ...live.config, scope: 'selected' }, rows: [], selected: [chats[1].id] },
    'relay.sessions': { chats, truncated: false }
  } },
  notify: { persisted: prefs, settings: { mode: 'notify', notify: false, enabled: true } },
  sessions: { persisted: sessions, requests: {
    'relay.get': { ...live, rows: [], muted: [rows[1].id] }, 'relay.sessions': { chats, truncated: false }
  } },
  records: { persisted: records, requests: { 'relay.get': live } },
  recent: { requests: { 'relay.get': { ...live, rows: [] } } },
  offline: { requests: { 'relay.get': () => { throw hostError('unavailable') } } },
  unavailable: { persisted: sessions, requests: {
    'relay.sessions': () => { throw hostError('unavailable') }
  } },
  storage: { storage: { 'relay.state.v1': { rows: null } } }
})
