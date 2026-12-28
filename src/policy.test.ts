import { test, assert } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { classify, configOf, defaults, schedule, valid } from './policy'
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
      for (let value = 0; value <= 6; value++) {
        const inside = value >= item.minimum && value <= item.maximum
        assert.equal(valid({ key: 'limit', value }), inside)
        if (inside) assert.equal(schedule({ ...defaults, limit: value }).length, value)
      }
    }
  }
  assert.deepEqual(raw, defaults)
  assert.deepEqual(configOf(raw), defaults)
  assert.equal(settings.length, 6)
})

test('裸数字、未知超时和人工操作优先于临时故障词', () => {
  for (const text of ['Unknown error after 500 ms', 'Failed to parse configuration at line 500',
    'Bad line 502', '429', 'error after 504 seconds', '等待用户输入超时', '用户已停止：请求超时',
    '等待人工确认：HTTP 503', 'Stopped by user: service unavailable', 'User input timeout',
    'HTTP 405: connection reset', 'HTTP 503: invalid parameter', 'HTTP 429: insufficient_quota',
    'Timed out waiting for user', 'timeout', '超时', 'HTTP 500 ' + 'x'.repeat(4096) + ' user cancelled']) {
    assert.equal(classify(text).retry, false, text)
  }
})

test('明确 HTTP、连接错误和结构化状态允许重试，冲突时只提醒', () => {
  for (const text of ['HTTP/1.1 503', 'HTTP status 502', 'Status code: 500', 'request timed out',
    'connection reset by peer', '网络连接中断', 'stream disconnected before completion', 'HTTP 429']) {
    assert.equal(classify(text).retry, true, text)
  }
  assert.equal(classify('', [503]).retry, true)
  assert.equal(classify('', ['ECONNRESET']).retry, true)
  assert.equal(classify('HTTP 503', [401]).retry, false)
  assert.equal(classify('HTTP 503', ['INVALID_REQUEST']).retry, false)
  assert.equal(classify('请求超时', ['another_code']).retry, false)
  assert.equal(classify('用户已停止', [502]).retry, false)
})
