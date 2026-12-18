// 路径段与根内约束：名字合法性、字符串根内判定、realpath 严格版防越界。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isInsideRoot, isInsideRootResolved, realPathOfStrict, segmentProblem } from '../lib/paths.js'

test('segmentProblem：各类非法段名与合法名', () => {
  assert.equal(segmentProblem('normal-name'), null)
  assert.equal(segmentProblem('中文名称'), null)
  assert.equal(segmentProblem(''), 'empty')
  assert.equal(segmentProblem(null), 'empty')
  assert.equal(segmentProblem('x'.repeat(10), 8), 'too-long')
  assert.equal(segmentProblem('.'), 'dot')
  assert.equal(segmentProblem('..'), 'dot')
  assert.equal(segmentProblem('.hidden'), 'hidden')
  assert.equal(segmentProblem('a/b'), 'separator')
  assert.equal(segmentProblem('a\\b'), 'separator')
  assert.equal(segmentProblem('a:b'), 'reserved-char')
  assert.equal(segmentProblem('a\u0000b'), 'control-char')
  assert.equal(segmentProblem('CON'), 'device-name')
  assert.equal(segmentProblem('con.md'), 'device-name')
  assert.equal(segmentProblem('NUL.txt'), 'device-name')
  assert.equal(segmentProblem(' lead'), 'padding')
  assert.equal(segmentProblem('trail '), 'padding')
  assert.equal(segmentProblem('trail.'), 'trailing-dot-or-space')
})

test('isInsideRoot：含根自身、拒绝兄弟前缀与父级', () => {
  const root = join(tmpdir(), 'dsh-root')
  assert.equal(isInsideRoot(root, root), true)
  assert.equal(isInsideRoot(root, join(root, 'a', 'b.md')), true)
  assert.equal(isInsideRoot(root, join(root, '..', 'dsh-root2')), false)
  assert.equal(isInsideRoot(root, join(root, '..', 'other')), false)
  assert.equal(isInsideRoot(root, 'dsh-root'), false)
})

test('realPathOfStrict / isInsideRootResolved：存在与不存在的后代都在根内', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-paths-'))
  try {
    const root = join(base, 'root')
    await mkdir(join(root, 'sub'), { recursive: true })
    const inside = join(root, 'sub', 'new.txt')
    const resolved = await realPathOfStrict(inside)
    assert.equal(resolved.endsWith(join('sub', 'new.txt')), true)
    assert.equal(await isInsideRootResolved(root, inside), true)
    assert.equal(await isInsideRootResolved(root, join(base, 'outside.txt')), false)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('realPathOfStrict / isInsideRootResolved：符号链接指向根外时拒绝', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-paths-'))
  try {
    const root = join(base, 'root')
    const outside = join(base, 'outside')
    await mkdir(root, { recursive: true })
    await mkdir(outside, { recursive: true })
    try {
      await symlink(outside, join(root, 'link'), 'dir')
    } catch {
      return // 权限不允许建符号链接的环境跳过这一项
    }
    await assert.rejects(() => realPathOfStrict(join(root, 'link', 'new.txt')), /符号链接/)
    assert.equal(await isInsideRootResolved(root, join(root, 'link', 'new.txt')), false)
    const realRoot = await realpath(root)
    assert.equal(realRoot.length > 0, true)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
