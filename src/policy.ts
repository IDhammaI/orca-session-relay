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

export function samePolicy(a: Config, b: Config) {
  return a.enabled === b.enabled && a.scope === b.scope && a.mode === b.mode &&
    a.limit === b.limit && a.delay === b.delay
}

export type Failure = { retry: boolean; reason: string }
export function review(reason: string): Failure { return { retry: false, reason } }

const temporary: Record<string, string> = {
  '408': '请求超时', '429': '请求限流', '500': '服务繁忙', '502': '服务繁忙',
  '503': '服务繁忙', '504': '请求超时', '529': '服务繁忙',
  ECONNRESET: '连接中断', EPIPE: '连接中断', ENETUNREACH: '连接中断',
  ETIMEDOUT: '请求超时', REQUEST_TIMEOUT: '请求超时', RATE_LIMIT_EXCEEDED: '请求限流',
  SERVICE_UNAVAILABLE: '服务繁忙', OVERLOADED_ERROR: '服务繁忙'
}

// 只认错误帧中的故障信号。人工介入和永久错误优先，耗时、行号等裸数字不是 HTTP 状态。
export function classify(raw: string, codes: unknown[] = []): Failure {
  const unknown = review('未识别的错误，请查看原会话')
  if (raw.length > 4096) return unknown
  const fields = codes.filter(c => c != null)
  if (fields.some(c => typeof c !== 'number' && typeof c !== 'string')) return unknown
  const signals = fields.map(c => String(c).trim().toUpperCase())
  const text = [raw, ...signals].join(' ').replace(/[_-]/g, ' ')
  if (/cancel|interrupt|user.{0,16}(stop|abort)|stopped by|manually|aborted|取消|(?:用户|手动|主动|已).{0,5}(停止|终止|中断|中止|打断)/i.test(text)) return review('会话已中断，请检查原会话')
  if (/unauthori[sz]ed|authenticat|[ls]og *in|sign *in|api.?key|token expired|登录|认证|密钥|\b401\b/i.test(text)) return review('请检查登录状态')
  if (/usage.?limit|quota|billing|credit balance|spend(ing)? limit|payment|额度|配额|余额|用量上限|\b402\b/i.test(text)) return review('请检查账号额度')
  if (/policy|permission|approval|forbidden|safety|blocked|denied|content.?filter|refus|confirm|user (input|action|response)|waiting for (the )?user|等待.{0,12}(用户|人工|输入|回复)|权限|安全|策略|审批|确认|拒绝|\b403\b/i.test(text)) return review('请在原会话检查权限或限制')
  if (/context.?length|context.?window|too many tokens|上下文|附件|invalid.?request|invalid.?param|bad request|not found|configuration|parse error|参数|配置|\b(400|404|409|413|422)\b/i.test(text)) return review('请检查输入或上下文')
  for (const m of raw.matchAll(/\b(?:HTTP(?:\/\d+(?:\.\d+)?)?(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(\d{3})\b/gi)) signals.push(m[1])
  if (signals.some(s => !Object.hasOwn(temporary, s))) return unknown
  const retry = (reason: string) => ({ retry: true, reason })
  if (signals.length) return retry(temporary[signals[0]])
  if (/\brate limit(?:ed| exceeded| reached)?\b|too many requests|限流|请求过于频繁/i.test(text)) return retry('请求限流')
  if (/\b(request|connection|connect|gateway|network|read|socket)\s+(?:timeout|timed? out)\b|\bETIMEDOUT\b|(?:请求|网络|连接|网关|读取)(?:已)?超时/i.test(text)) return retry('请求超时')
  if (/\b(stream (?:disconnected|closed|reset)|connection (?:lost|reset|closed|aborted|failed)|network (?:error|failure|disconnected|unreachable)|socket hang up|ECONNRESET|ENETUNREACH|EPIPE)\b|网络(?:已)?(断开|中断|错误)|连接(?:已)?(中断|断开|重置)/i.test(text)) return retry('连接中断')
  if (/\b(service (?:is )?(busy|unavailable)|bad gateway|overloaded|providerunavailable|internal server error)\b|服务(?:器)?(?:暂时)?(繁忙|不可用)/i.test(text)) return retry('服务繁忙')
  return unknown
}
