import type { Config, Change } from './protocol'

export const defaults: Config = { enabled: false, scope: 'all', mode: 'retry', limit: 3, delay: 'backoff', notify: true }
export const maxList = 300
export const maxLimit = 999
export const backoffSteps = [5, 15, 30, 60, 120]
export function inScope(scope: Config['scope'], lists: { muted: string[]; selected: string[] }, id: string) {
  return scope === 'all' ? !lists.muted.includes(id) : lists.selected.includes(id)
}
export function valid(c: Change): boolean {
  if (!c) return false
  switch (c.key) {
    case 'enabled': case 'notify': return typeof c.value === 'boolean'
    case 'scope': return c.value === 'all' || c.value === 'selected'
    case 'mode': return c.value === 'retry' || c.value === 'notify'
    case 'limit': return Number.isInteger(c.value) && c.value >= 0 && c.value <= maxLimit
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

export function reachedLimit(limit: number, count: number) {
  return limit > 0 && count >= limit
}

export function delaySeconds(c: Config, count: number): number {
  const step = backoffSteps[Math.min(Math.max(0, count), backoffSteps.length - 1)]
  return c.delay === 'backoff' ? step : Number(c.delay)
}

export function schedule(c: Config): number[] {
  const length = c.limit > 0 && c.limit < backoffSteps.length ? c.limit : backoffSteps.length
  return Array.from({ length }, (_, i) => delaySeconds(c, i))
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

// 除用户主动停止、等待人工确认和额度不足外，所有错误都在重试上限内自动重试；原因仅用于展示。
export function classify(raw: string, codes: unknown[] = []): Failure {
  const head = raw.slice(0, 4096)
  const signals = codes.filter(c => c != null && (typeof c === 'number' || typeof c === 'string'))
    .map(c => String(c).trim().toUpperCase())
  for (const m of head.matchAll(/\b(?:HTTP(?:\/\d+(?:\.\d+)?)?(?:\s+status)?|status(?:\s+code)?|API Error:?|"(?:status|code)")\s*[:=]?\s*"?(\d{3})"?\b/gi)) signals.push(m[1])
  const lead = /^\s*(\d{3})\b/.exec(head)
  if (lead) signals.push(lead[1])
  const text = [head, ...signals].join(' ').replace(/[_-]/g, ' ')
  if (/cancel|interrupted by (?:the )?user|user.{0,16}(stop|abort|interrupt)|stopped by|manually|(?<!connection )\baborted\b|取消|(?:用户|手动|主动|已).{0,5}(停止|终止|中断|中止|打断)/i.test(text)) return review('会话已中断，请检查原会话')
  if (/approval|\bconfirm|user (input|action|response)|waiting for (the )?user|等待.{0,12}(用户|人工|输入|回复)|审批|确认/i.test(text)) return review('等待人工确认，请检查原会话')
  // 各中转站的额度错误码不统一（402、429 insufficient_quota、403/400 加余额文案），按状态码和关键词一起识别。
  if (signals.includes('402') || /\b(?:error|code)\s*[:=]?\s*402\b|insufficient (?:(?:user|account|token) )?(?:quota|balance|credits?|funds?)|(?:more|out of|no|not enough|low|purchase) credits?|credit balance|(?:balance|quota) (?:is )?(?:too low|not enough|exceeded|exhausted|depleted)|exceeded your (?:current )?quota|can only afford|billing|payment required|arrears|(?:余额|额度|配额)不足|(?:额度|配额)(?:已)?(?:用尽|用完|耗尽)|预扣费|欠费|充值/i.test(text)) {
    return review('额度不足，请充值后在原会话继续')
  }
  const retry = (reason: string) => ({ retry: true, reason })
  const known = signals.find(s => Object.hasOwn(temporary, s))
  if (known) return retry(temporary[known])
  if (/unauthori[sz]ed|authenticat|[ls]og *in|sign *in|api.?key|token expired|登录|认证|密钥|\b401\b/i.test(text)) return retry('登录异常')
  if (/usage.?limit|spend(ing)? limit|用量上限/i.test(text)) return retry('用量受限')
  if (/policy|permission|forbidden|safety|blocked|denied|content.?filter|refus|权限|安全|策略|拒绝|\b403\b/i.test(text)) return retry('权限或限制')
  if (/context.?length|context.?window|too many tokens|上下文|附件|invalid.?request|invalid.?param|bad request|validation|not found|configuration|parse error|参数|配置|\b(400|404|409|413|422)\b/i.test(text)) return retry('请求校验失败')
  if (/rate limit|too many requests|限流|请求过于频繁/i.test(text)) return retry('请求限流')
  if (/time(?:d)? ?out|ETIMEDOUT|超时/i.test(text)) return retry('请求超时')
  if (/stream (?:disconnected|closed|reset)|connection (?:lost|reset|closed|aborted|failed)|network|socket hang up|ECONNRESET|ENETUNREACH|EPIPE|网络|连接/i.test(text)) return retry('连接中断')
  if (/service|bad gateway|overloaded|unavailable|internal server error|busy|繁忙|不可用/i.test(text)) return retry('服务繁忙')
  return retry('未识别的错误')
}
