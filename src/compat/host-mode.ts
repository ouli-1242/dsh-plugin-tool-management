// 宿主运行模式：完整功能，还是只保留升级入口。
//
// 判据只有一个 —— 宿主版本是否落在完整功能范围内。名称、成员都在不代表语义没变，所以
// 不能用能力探测结果替代版本判定；反过来，版本判定也不能替代能力探测：完整范围内的宿主
// 仍要逐项探测缺了哪些成员。

import * as semver from 'semver'
import { hostRootCandidates, hostVersionOf, VERIFIED_HOST_VERSION, VERIFIED_HOST_VERSIONS } from './host-roots.js'
import { EXPECTED_PEER_RANGE, SUPPORTED_HOST_RANGE } from './host-ranges.js'

/** `full` = 装配管理功能；`update-only` = 只保留版本与升级入口，不执行任何管理写操作。 */
export type HostMode = 'full' | 'update-only'

/** 一次模式判定的完整依据，HTTP 载荷与界面提示共用。 */
export interface HostModeInfo {
  mode: HostMode
  /** 实际运行中的宿主版本；读不到 = null（按仅更新处理）。 */
  hostVersion: string | null
  /** 最近一次对着做适配验证的版本。 */
  verifiedVersion: string
  /** 本插件适配验证过的宿主版本清单。 */
  verifiedVersions: readonly string[]
  /** 允许完整功能的代际范围。 */
  supportedRange: string
  /** 安装 / 挂载范围（`engines.dsh` 与 peer）。 */
  installRange: string
}

let cachedHostVersion: string | null | undefined

/**
 * 正在运行本插件的宿主版本。
 *
 * 按 `hostRootCandidates()` 的优先级逐个读清单：运行中的宿主入口 → 桌面版 `app.asar` →
 * profile 投影树 → 全局安装 → 解析锚点。只缓存成功结果；读不到时下次再试，避免一次
 * 启动早期的读取失败把进程永久钉在 `null`。
 *
 * @returns 版本号；没有任何可读的宿主安装时为 null
 */
export function runningHostVersion(): string | null {
  if (cachedHostVersion !== undefined) return cachedHostVersion
  try {
    for (const dir of hostRootCandidates()) {
      const version = hostVersionOf(dir)
      if (version !== null && semver.valid(version)) {
        cachedHostVersion = version
        return version
      }
    }
  } catch {
    // 候选枚举本身失败时按读不到处理；仅更新模式比抛错更适合未知宿主。
  }
  return null
}

/**
 * 宿主版本 → 运行模式。
 *
 * 读不到或非法版本一律 `update-only`：无法确认安全性时选择不改数据。
 *
 * @param version 宿主版本；null 表示读不到
 * @returns 完整功能或仅更新
 */
export function hostModeOf(version: string | null): HostMode {
  if (version === null || !semver.valid(version)) return 'update-only'
  return semver.satisfies(version, SUPPORTED_HOST_RANGE) ? 'full' : 'update-only'
}

/**
 * 一次模式判定：模式 + 界面与接口要展示的版本口径。
 *
 * @param version 宿主版本；省略时读当前运行中的宿主
 * @returns 模式与三段版本字符串
 */
export function hostModeInfo(version: string | null = runningHostVersion()): HostModeInfo {
  return {
    mode: hostModeOf(version),
    hostVersion: version,
    verifiedVersion: VERIFIED_HOST_VERSION,
    verifiedVersions: VERIFIED_HOST_VERSIONS,
    supportedRange: SUPPORTED_HOST_RANGE,
    installRange: EXPECTED_PEER_RANGE,
  }
}
