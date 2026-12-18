// 宿主适配口径同步检查：package.json、兼容范围常量与文档必须同源。
//
// 检查项（与 docs/HOST-ADAPT.md、AGENTS.md「宿主适配」一节对应）：
//   · engines.dsh 与全部 11 个 @deepseek-ai/dsh-* peer 等于 EXPECTED_PEER_RANGE，且不含 ^；
//   · SUPPORTED_HOST_RANGE 严格窄于 EXPECTED_PEER_RANGE；
//   · VERIFIED_HOST_VERSIONS 非空、升序无重复，全部落在两个范围内，最后一版等于 VERIFIED_HOST_VERSION；
//   · EXPECTED_MIN_HOST_VERSION 等于安装范围的下界；
//   · 文档里记录的当前范围与已验证清单与常量一致。
//
// 需要在 npm run build 之后运行（读 lib/ 产物）；接入 check:host 与 prepublishOnly。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import {
  EXPECTED_MIN_HOST_VERSION,
  EXPECTED_PEER_RANGE,
  SUPPORTED_HOST_RANGE,
  VERIFIED_HOST_VERSION,
  VERIFIED_HOST_VERSIONS,
} from '../lib/compat/probe.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const failures = []
const check = (ok, message) => { if (!ok) failures.push(message) }

check(pkg.engines && pkg.engines.dsh === EXPECTED_PEER_RANGE,
  `engines.dsh（${pkg.engines?.dsh}）应等于 EXPECTED_PEER_RANGE（${EXPECTED_PEER_RANGE}）`)
check(!String(pkg.engines?.dsh ?? '').includes('^'), 'engines.dsh 不得使用 ^')
check(!EXPECTED_PEER_RANGE.includes('^'), 'EXPECTED_PEER_RANGE 不得使用 ^')
check(!SUPPORTED_HOST_RANGE.includes('^'), 'SUPPORTED_HOST_RANGE 不得使用 ^')

const dshPeers = Object.entries(pkg.peerDependencies || {})
  .filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
check(dshPeers.length === 11, `@deepseek-ai/dsh-* peer 应有 11 个，实际 ${dshPeers.length} 个`)
for (const [name, range] of dshPeers) {
  check(range === EXPECTED_PEER_RANGE, `peer ${name}（${range}）应等于 ${EXPECTED_PEER_RANGE}`)
  check(!String(range).includes('^'), `peer ${name} 不得使用 ^`)
}

check(semver.subset(SUPPORTED_HOST_RANGE, EXPECTED_PEER_RANGE, { includePrerelease: true }),
  `SUPPORTED_HOST_RANGE（${SUPPORTED_HOST_RANGE}）应是 EXPECTED_PEER_RANGE（${EXPECTED_PEER_RANGE}）的子集`)
check(!semver.subset(EXPECTED_PEER_RANGE, SUPPORTED_HOST_RANGE, { includePrerelease: true }),
  'SUPPORTED_HOST_RANGE 应严格窄于 EXPECTED_PEER_RANGE')

check(Array.isArray(VERIFIED_HOST_VERSIONS) && VERIFIED_HOST_VERSIONS.length > 0, 'VERIFIED_HOST_VERSIONS 不能为空')
for (let i = 1; i < VERIFIED_HOST_VERSIONS.length; i += 1) {
  check(semver.gt(VERIFIED_HOST_VERSIONS[i], VERIFIED_HOST_VERSIONS[i - 1]),
    `VERIFIED_HOST_VERSIONS 必须按版本升序且无重复：${VERIFIED_HOST_VERSIONS[i - 1]} -> ${VERIFIED_HOST_VERSIONS[i]}`)
}
for (const version of VERIFIED_HOST_VERSIONS) {
  check(semver.satisfies(version, EXPECTED_PEER_RANGE, { includePrerelease: true }),
    `已验证版本 ${version} 不在安装范围 ${EXPECTED_PEER_RANGE}`)
  check(semver.satisfies(version, SUPPORTED_HOST_RANGE),
    `已验证版本 ${version} 不在完整功能范围 ${SUPPORTED_HOST_RANGE}`)
}
check(VERIFIED_HOST_VERSION === VERIFIED_HOST_VERSIONS[VERIFIED_HOST_VERSIONS.length - 1],
  `VERIFIED_HOST_VERSION（${VERIFIED_HOST_VERSION}）应取清单最后一版`)
check(EXPECTED_MIN_HOST_VERSION === (semver.minVersion(EXPECTED_PEER_RANGE)?.version ?? VERIFIED_HOST_VERSION),
  `EXPECTED_MIN_HOST_VERSION（${EXPECTED_MIN_HOST_VERSION}）应等于安装范围下界`)

const hostAdaptDoc = join(root, 'docs', 'HOST-ADAPT.md')
if (existsSync(hostAdaptDoc)) {
  const doc = readFileSync(hostAdaptDoc, 'utf8')
  check(doc.includes('`' + EXPECTED_PEER_RANGE + '`'), `docs/HOST-ADAPT.md 未记录当前 EXPECTED_PEER_RANGE（${EXPECTED_PEER_RANGE}）`)
  check(doc.includes('`' + SUPPORTED_HOST_RANGE + '`'), `docs/HOST-ADAPT.md 未记录当前 SUPPORTED_HOST_RANGE（${SUPPORTED_HOST_RANGE}）`)
  for (const version of VERIFIED_HOST_VERSIONS) {
    check(doc.includes('`' + version + '`'), `docs/HOST-ADAPT.md 未记录已验证版本 ${version}`)
  }
} else {
  check(false, '缺少 docs/HOST-ADAPT.md')
}

const compatDoc = join(root, 'docs', 'COMPATIBILITY.md')
if (existsSync(compatDoc)) {
  const doc = readFileSync(compatDoc, 'utf8')
  check(doc.includes('`' + EXPECTED_PEER_RANGE + '`'), `docs/COMPATIBILITY.md 未记录当前安装范围，请重跑 node scripts/compat-matrix.mjs`)
  check(doc.includes('`' + SUPPORTED_HOST_RANGE + '`'), `docs/COMPATIBILITY.md 未记录当前完整功能范围，请重跑 node scripts/compat-matrix.mjs`)
  for (const version of VERIFIED_HOST_VERSIONS) {
    check(doc.includes('`' + version + '`'), `docs/COMPATIBILITY.md 未记录已验证版本 ${version}，请重跑 node scripts/compat-matrix.mjs`)
  }
} else {
  check(false, '缺少 docs/COMPATIBILITY.md')
}

if (failures.length > 0) {
  console.error(`[host-sync] ✘ 宿主适配口径不同源，共 ${failures.length} 处：`)
  for (const failure of failures) console.error('  - ' + failure)
  process.exit(1)
}
console.log(`[host-sync] ✔ 宿主适配口径一致（安装范围 ${EXPECTED_PEER_RANGE}，完整功能范围 ${SUPPORTED_HOST_RANGE}，已验证 ${VERIFIED_HOST_VERSIONS.length} 版）`)
