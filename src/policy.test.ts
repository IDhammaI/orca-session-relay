import { test, assert } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { classify, configOf, defaults, delaySeconds, reachedLimit, schedule, valid } from './policy'
import type { Change } from './protocol'

test('六项设置的默认值、选项及重试区间和清单一致', () => {
  const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
  const settings = manifest.contributes.settings
  const raw: Record<string, unknown> = {}
  for (const item of settings) {
    raw[item.key] = item.default
    for (const value of item.enum ?? [true, false]) {
      if (item.type === 'integer') continue
      assert.equal(valid({ key: item.key, value } as Change), true)
    }
    if (item.key === 'limit') {
      for (const value of [-1, 0, 1, 3, 5, 25, 999, 1000, 1.5]) {
        const inside = Number.isInteger(value) && value >= item.minimum && value <= item.maximum
        assert.equal(valid({ key: 'limit', value }), inside)
      }
      for (let value = 1; value <= 5; value++) {
        assert.equal(schedule({ ...defaults, limit: value }).length, value)
      }
      assert.deepEqual(schedule({ ...defaults, limit: 0 }), [5, 15, 30, 60, 120])
      assert.deepEqual(schedule({ ...defaults, limit: 25 }), [5, 15, 30, 60, 120])
      assert.equal(delaySeconds({ ...defaults, limit: 0 }, 12), 120)
      assert.equal(delaySeconds({ ...defaults, delay: '15', limit: 0 }, 12), 15)
      assert.equal(reachedLimit(0, 100), false)
      assert.equal(reachedLimit(25, 24), false)
      assert.equal(reachedLimit(25, 25), true)
    }
  }
  assert.deepEqual(raw, defaults)
  assert.deepEqual(configOf(raw), defaults)
  assert.equal(settings.length, 6)
})

test('除用户停止、等待确认和额度不足外，所有错误都允许重试', () => {
  for (const text of [
    '用户已停止：请求超时', '等待人工确认：HTTP 503', 'Stopped by user: service unavailable',
    'User input timeout', 'Timed out waiting for user', 'Request interrupted by user', '用户已停止',
    'API Error: 402 This request requires more credits, or fewer max_tokens. You requested up to 128000 tokens, but can only afford 1.',
    'HTTP 429: insufficient_quota',
    'API Error: 429 {"error":{"type":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details."}}',
    'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
    'API Error: 403 {"error":{"message":"预扣费额度失败, 用户剩余额度: ￥0.000100"}}',
    'API Error: 403 令牌额度已用尽',
    '账户余额不足，请充值'
  ]) {
    assert.equal(classify(text).retry, false, text)
  }
  for (const text of ['HTTP/1.1 503', 'HTTP status 502', 'Status code: 500', 'request timed out',
    'connection reset by peer', 'connection aborted', '网络连接中断', 'stream disconnected before completion',
    'HTTP 429', 'API Error: 429 rate_limit_exceeded',
    'Unknown error after 500 ms', 'Unknown error after 402 ms', 'HTTP 503: invalid parameter', 'timeout', '',
    'API Error: 400 {"type":"error","error":{"type":"ValidationException","message":"The number of toolResult blocks at messages.402.content exceeds the number of toolUse blocks of previous turn."}}',
    'API Error: 400 The model returned the following errors: thinking: Input should be a valid dictionary',
    'API Error: 504 Service Interruption. This is a server-side issue',
    'HTTP 500 ' + 'x'.repeat(4096) + ' user cancelled']) {
    assert.equal(classify(text).retry, true, text)
  }
  assert.equal(classify('', [503]).reason, '服务繁忙')
  assert.equal(classify('API Error: 504 Service Interruption').reason, '请求超时')
  assert.equal(classify('HTTP 503', [401]).retry, true)
  assert.equal(classify('HTTP 503', [402]).retry, false)
  assert.equal(classify('Too Many Requests', [429, 'insufficient_quota']).retry, false)
  assert.equal(classify('Too Many Requests', [429, 'rate_limit_exceeded']).retry, true)
  assert.equal(classify('请求超时', [{}]).retry, true)
})

