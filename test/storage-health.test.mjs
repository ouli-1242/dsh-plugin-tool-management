// 存储自检：目录缺失 / 非目录、写锁活/死/坏、侧车不可读/损坏。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectStorageHealth, isProcessAlive } from '../lib/runtime/storage-health.js'

async function tempHub() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-health-'))
  return { root, hub: join(root, 'hub'), cleanup: () => rm(root, { recursive: true, force: true }) }
}

test('isProcessAlive：当前进程活着，非法 pid 与不存在的大 pid 为假', () => {
  assert.equal(isProcessAlive(process.pid), true)
  assert.equal(isProcessAlive(0), false)
  assert.equal(isProcessAlive(-1), false)
  assert.equal(isProcessAlive(2147483646), false)
})

test('不存在的 hub 与全新空 hub 都不报问题', async () => {
  const { hub, cleanup } = await tempHub()
  try {
    assert.deepEqual(await inspectStorageHealth({ hubDir: hub, sidecars: ['a.json'] }), [])
    await mkdir(hub, { recursive: true })
    assert.deepEqual(await inspectStorageHealth({ hubDir: hub, sidecars: ['a.json'] }), [])
  } finally {
    await cleanup()
  }
})

test('hub 路径不是目录', async () => {
  const { root, hub, cleanup } = await tempHub()
  try {
    await writeFile(hub, 'not a directory', 'utf8')
    const issues = await inspectStorageHealth({ hubDir: hub, sidecars: [] })
    assert.equal(issues.length, 1)
    assert.equal(issues[0].code, 'hub.not-directory')
    assert.equal(issues[0].path, '.')
  } finally {
    await cleanup()
    assert.ok(root)
  }
})

test('写锁：内容非法 / 持有者已死 / 持有者活着', async () => {
  const { hub, cleanup } = await tempHub()
  try {
    await mkdir(hub, { recursive: true })
    const lock = join(hub, '.write.lock')
    await writeFile(lock, 'garbage', 'utf8')
    let issues = await inspectStorageHealth({ hubDir: hub, sidecars: [] })
    assert.deepEqual(issues.map((x) => x.code), ['lock.invalid'])

    await writeFile(lock, JSON.stringify({ pid: 424242, at: 1, token: 't' }), 'utf8')
    issues = await inspectStorageHealth({ hubDir: hub, sidecars: [], pidAlive: () => false })
    assert.equal(issues.length, 1)
    assert.equal(issues[0].code, 'lock.stale')
    assert.equal(issues[0].pid, 424242)

    issues = await inspectStorageHealth({ hubDir: hub, sidecars: [], pidAlive: () => true })
    assert.equal(issues.length, 1)
    assert.equal(issues[0].code, 'lock.contended')
    assert.equal(issues[0].pid, 424242)
  } finally {
    await cleanup()
  }
})

test('侧车：缺失忽略、合法通过、损坏报 corrupt、不可读报 unreadable', async () => {
  const { hub, cleanup } = await tempHub()
  try {
    await mkdir(hub, { recursive: true })
    await writeFile(join(hub, 'good.json'), '\uFEFF{"version":1}', 'utf8')
    await writeFile(join(hub, 'bad.json'), '{broken', 'utf8')
    await mkdir(join(hub, 'dir.json'))
    const issues = await inspectStorageHealth({ hubDir: hub, sidecars: ['missing.json', 'good.json', 'bad.json', 'dir.json'] })
    assert.deepEqual(issues.map((x) => [x.code, x.path]), [
      ['sidecar.corrupt', 'bad.json'],
      ['sidecar.unreadable', 'dir.json'],
    ])
  } finally {
    await cleanup()
  }
})
