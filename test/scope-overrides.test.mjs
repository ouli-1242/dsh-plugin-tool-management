// 会话作用域纯函数：形状归一化、四层叠加、进出场景、工具表默认名单迁移。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  effectiveFlag,
  enterSceneInScope,
  exitSceneInScope,
  isKeepableScope,
  layeredFlag,
  migrateScopeToolTableDefaults,
  normalizeScopeOverrides,
  normalizeSessionScope,
  renameSceneInScope,
} from '../lib/scope/scope-overrides.js'
import { pruneSessionScopes } from '../lib/scope/store.js'

test('normalizeScopeOverrides：夹掉非法记录键与坏值，模式缺省为 session', () => {
  const raw = JSON.parse(JSON.stringify({
    mode: 'bogus',
    sessions: {
      s1: { scene: 'work', skills: { a: true, bad: 'yes' }, locked: true },
      __proto__: { scene: 'bad' },
      'bad\u0000key': { scene: 'x' },
      empty: {},
    },
  }))
  const normalized = normalizeScopeOverrides(raw)
  assert.equal(normalized.version, 1)
  assert.equal(normalized.mode, 'session')
  assert.deepEqual(Object.keys(normalized.sessions), ['s1'])
  assert.equal(normalized.sessions.s1.scene, 'work')
  assert.deepEqual({ ...normalized.sessions.s1.skills }, { a: true })
  assert.equal(normalized.sessions.s1.locked, true)
  assert.equal(normalizeScopeOverrides({ mode: 'workspace' }).mode, 'workspace')
  assert.equal(normalizeScopeOverrides(null).mode, 'session')
})

test('normalizeSessionScope：保留元数据与合法覆盖，丢弃无效项', () => {
  const scope = normalizeSessionScope({
    scene: 's',
    detached: true,
    locked: true,
    skills: { a: false },
    prompt: { presetId: 'preset-a', baseline: 'base' },
    toolTableHidden: ['x', 'x', ''],
    baseline: { scene: null, flags: { skills: { a: true } }, toolTableHidden: ['y'], capturedAt: 't' },
  })
  assert.equal(scope.scene, 's')
  assert.equal(scope.detached, true)
  assert.equal(scope.locked, true)
  assert.deepEqual({ ...scope.skills }, { a: false })
  assert.deepEqual(scope.prompt, { presetId: 'preset-a', baseline: 'base' })
  assert.deepEqual(scope.toolTableHidden, ['x'])
  assert.deepEqual(scope.baseline.toolTableHidden, ['y'])
  assert.equal(isKeepableScope(normalizeSessionScope({ locked: true })), true)
  assert.equal(isKeepableScope(normalizeSessionScope({ baseline: { scene: null, flags: {} } })), true)
  assert.equal(normalizeSessionScope({}), undefined)
  assert.equal(normalizeSessionScope({ prompt: { presetId: '../bad' } }), undefined)
})

test('layeredFlag / effectiveFlag：覆盖 > 场景层 > 脱离基线 > 全局', () => {
  const archive = { skills: ['root/a'] }
  const scoped = { scene: 'work' }
  assert.equal(layeredFlag(scoped, archive, 'skills', 'root/a'), true)
  assert.equal(layeredFlag(scoped, archive, 'skills', 'root/b'), false)
  assert.equal(layeredFlag(scoped, undefined, 'skills', 'root/a'), undefined)
  assert.equal(effectiveFlag(scoped, archive, 'skills', 'root/b', true), false)
  // 技能段已定义：未勾的 root/c 在场景下为 false，不回落到全局
  assert.equal(effectiveFlag(scoped, archive, 'skills', 'root/c', true), false)
  // 场景档案没有该段：这一层没话说，落到全局
  assert.equal(effectiveFlag(scoped, {}, 'skills', 'root/c', true), true)
  assert.equal(effectiveFlag({ ...scoped, skills: { 'root/a': false } }, archive, 'skills', 'root/a', true), false)

  const detached = {
    detached: true,
    baseline: { scene: null, flags: { skills: { 'root/z': true } } },
  }
  assert.equal(layeredFlag(detached, archive, 'skills', 'root/z'), true)
  assert.equal(effectiveFlag(detached, archive, 'skills', 'root/z', false), true)

  const childScope = { mcpTools: { 'srv/tool': true } }
  assert.equal(effectiveFlag(childScope, undefined, 'mcp', 'srv', false), true)
  assert.equal(effectiveFlag(childScope, undefined, 'mcp', 'srv', true), true)
})

test('enterSceneInScope / exitSceneInScope：清逐格覆盖，保留提示词、基线与工具表语义', () => {
  const before = {
    scene: 'old',
    detached: true,
    locked: true,
    skills: { a: true },
    scenePrompt: undefined,
    prompt: { content: 'p' },
    toolTableHidden: ['h'],
    baseline: { scene: null, flags: {} },
  }
  const entered = enterSceneInScope(before, 'new')
  assert.equal(entered.changed, true)
  assert.equal(entered.scope.scene, 'new')
  assert.equal(entered.scope.detached, undefined)
  assert.equal(entered.scope.skills, undefined)
  assert.equal(entered.scope.prompt.content, 'p')
  assert.deepEqual(entered.scope.toolTableHidden, ['h'])
  assert.equal(entered.scope.locked, true)

  const exited = exitSceneInScope(entered.scope)
  assert.equal(exited.scope.scene, undefined)
  assert.equal(exited.scope.detached, true)
  assert.equal(exited.scope.toolTableHidden, undefined)
  assert.equal(exited.scope.prompt.content, 'p')
  assert.deepEqual(exited.scope.baseline, { scene: null, flags: {} })
})

test('migrateScopeToolTableDefaults：只补新增默认工具，已有不重复', () => {
  const overrides = {
    version: 1,
    mode: 'session',
    sessions: {
      s1: { toolTableHidden: ['a'] },
      s2: { toolTableHidden: ['linkage_manager'] },
      s3: {},
    },
  }
  const migrated = migrateScopeToolTableDefaults(overrides)
  assert.deepEqual(migrated.sessions.s1.toolTableHidden, ['a', 'linkage_manager'])
  assert.deepEqual(migrated.sessions.s2.toolTableHidden, ['linkage_manager'])
  assert.equal(migrated.sessions.s3.toolTableHidden, undefined)
})

test('pruneSessionScopes：保留活会话与工作区键，剪掉已删除会话', () => {
  const result = pruneSessionScopes(
    { s1: {}, 'ws:/proj': {}, dead: {} },
    new Set(['s1']),
  )
  assert.deepEqual(Object.keys(result.sessions), ['s1', 'ws:/proj'])
  assert.equal(result.pruned, 1)
})

test('renameSceneInScope：会话钉住场景与记忆键一并改名', () => {
  const scope = { scene: 'old', memory: { 'old/m1': true, 'other/m2': false } }
  const renamed = renameSceneInScope(scope, 'old', 'new')
  assert.equal(renamed.changed, true)
  assert.equal(renamed.scope.scene, 'new')
  assert.deepEqual({ ...renamed.scope.memory }, { 'new/m1': true, 'other/m2': false })
  assert.equal(scope.scene, 'old')
  assert.equal(renameSceneInScope({ scene: 'x' }, 'old', 'new').changed, false)
})
