import type { Config, Change } from './protocol'

export const defaults: Config = { enabled: false, scope: 'all', mode: 'retry', limit: 3, delay: 'backoff', notify: true }
export const maxList = 300
export function inScope(scope: Config['scope'], lists: { muted: string[]; selected: string[] }, id: string) {
  return scope === 'all' ? !lists.muted.includes(id) : lists.selected.includes(id)
}
export function valid(c: Change): boolean {
  if (!c) return false
  switch (c.key) {
    case 'enabled': case 'notify': return typeof c.value === 'boolean'
    case 'scope': return c.value === 'all' || c.value === 'selected'
    case 'mode': return c.value === 'retry' || c.value === 'notify'
    case 'limit': return Number.isInteger(c.value) && c.value >= 1 && c.value <= 5
    case 'delay': return ['backoff','15','30','60','180'].includes(c.value)
    default: return false
  }
}

export function configOf(raw: Record<string, unknown>): Config {
  const config = { ...defaults }
  for (const key of Object.keys(config) as (keyof Config)[]) {
    if (raw[key] === undefined) continue
    if (!valid({ key, value: raw[key] } as Change)) throw new Error('配置值不可用，请检查插件设置')
    Object.assign(config, { [key]: raw[key] })
  }
  return config
}

export function schedule(c: Config): number[] {
  return [5, 15, 30, 60, 120].slice(0, c.limit).map(n => c.delay === 'backoff' ? n : Number(c.delay))
}

export type Failure = { retry: boolean; reason: string }
export function review(reason: string): Failure { return { retry: false, reason } }

// 只分类最后的错误帧。先排除人工操作、权限、计费等情况，避免“登录超时”被当成网络故障。
export function classify(raw: string): Failure {
  const text = raw.slice(0, 4096)
  if (/cancel|interrupt|user.?stop|manually|已取消|手动停止|用户中断|已中止/i.test(text)) return review('会话已中断，请检查原会话')
  if (/unauthori[sz]ed|authenticat|[ls]og[ -]?in|sign[ -]?in|api.?key|token expired|登录|认证|密钥|\b401\b/i.test(text)) return review('请检查登录状态')
  if (/usage.?limit|quota|billing|credit balance|spend(ing)? limit|payment|额度|配额|余额|用量上限|\b402\b/i.test(text)) return review('请检查账号额度')
  if (/policy|permission|approval|forbidden|safety|blocked|denied|content.?filter|refus|权限|安全|策略|审批|确认|拒绝|\b403\b/i.test(text)) return review('请在原会话检查权限或限制')
  if (/context.?length|context.?window|too many tokens|上下文|附件|invalid.?request|invalid.?param|bad request|not found|参数错误|\b(400|404|409|413|422)\b/i.test(text)) return review('请检查输入或上下文')
  const retry = (reason: string) => ({ retry: true, reason })
  if (/rate.?limit|too many requests|限流|请求过于频繁|\b429\b/i.test(text)) return retry('请求限流')
  if (/timeout|timed?\s*out|超时|\b(408|504)\b/i.test(text)) return retry('请求超时')
  if (/stream.{0,16}(disconnect|closed|reset)|connection.{0,16}(lost|reset|closed|abort|fail)|network.{0,16}(error|fail|disconnect|unreachable)|socket hang up|ECONNRESET|网络.{0,8}(断开|中断|错误)|连接.{0,8}(中断|断开|重置)/i.test(text)) return retry('连接中断')
  if (/service (is )?(busy|unavailable)|overloaded|temporarily unavailable|providerunavailable|服务.{0,4}(繁忙|不可用)|\b(500|502|503|529)\b/i.test(text)) return retry('服务繁忙')
  return review('未识别的错误，请查看原会话')
}
