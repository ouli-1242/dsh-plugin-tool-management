// 回收站保留期：侧车解析与到期判据（含改设置重置倒计时）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { expiredTrashIds, MS_PER_DAY, parseTrashRetention } from '../lib/trash-retention.js'

const now = Date.parse('2026-06-01T00:00:00.000Z')
const daysAgo = (n) => new Date(now - n * MS_PER_DAY).toISOString()

test('parseTrashRetention：坏值与负数归零，合法值保留', () => {
  assert.deepEqual(parseTrashRetention(null), { retentionDays: 0, updatedAt: 0 })
  assert.deepEqual(parseTrashRetention({ retentionDays: -1, updatedAt: -5 }), { retentionDays: 0, updatedAt: 0 })
  assert.deepEqual(parseTrashRetention({ retentionDays: '7', updatedAt: '123' }), { retentionDays: 7, updatedAt: 123 })
  assert.deepEqual(parseTrashRetention({ retentionDays: Infinity }), { retentionDays: 0, updatedAt: 0 })
})

test('expiredTrashIds：保留期关闭不清扫；缺失或坏 deletedAt 不清扫', () => {
  const entries = [
    { id: 'old', deletedAt: daysAgo(30) },
    { id: 'bad', deletedAt: 'not-a-date' },
    { id: 'missing', deletedAt: '' },
  ]
  assert.deepEqual(expiredTrashIds(entries, 0, now), [])
  assert.deepEqual(expiredTrashIds(entries, -3, now), [])
  assert.deepEqual(expiredTrashIds(entries, 7, now), ['old'])
})

test('expiredTrashIds：到期基线取 max(deletedAt, updatedAt)，改设置重置倒计时', () => {
  const entries = [
    { id: 'older', deletedAt: daysAgo(10) },
    { id: 'newer', deletedAt: daysAgo(2) },
  ]
  const changedAt = now - 1 * MS_PER_DAY
  assert.deepEqual(expiredTrashIds(entries, 7, now, changedAt), [])
  assert.deepEqual(expiredTrashIds(entries, 7, now + 6 * MS_PER_DAY, changedAt).sort(), ['newer', 'older'])
  // 边界：baseline 恰好等于 cutoff 时算到期
  const boundary = [{ id: 'edge', deletedAt: new Date(now - 7 * MS_PER_DAY).toISOString() }]
  assert.deepEqual(expiredTrashIds(boundary, 7, now), ['edge'])
})
