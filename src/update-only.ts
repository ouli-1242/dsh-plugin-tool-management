// 仅更新模式的最小装配。
//
// 触发条件只有一个：宿主版本不在完整功能范围内（见 `compat/host-mode.ts`）。此时插件仍要
// 挂上、仍要能在设置里显示升级入口，但不能装配任何管理服务、模型工具或启动期对账 ——
// 未验证宿主上的同名成员可能已经改了语义，能力探测看不出来，唯一安全的做法是不写。
//
// 因此这里只做四件事：
//   · 注册 `plugin-version` / `update-status` 两个只读 HTTP op；
//   · 建一个更新检查器（缓存落插件 hub，网络失败只影响检查结论）；
//   · 写插件自己的挂载心跳（不碰宿主 / 用户数据）；
//   · 让客户端凭 `mode: 'update-only'` 渲染升级卡，而不是完整设置面板。

import type { Context } from '@deepseek-ai/cordis'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { hubPath } from './hub.js'
import { installHttpApi, type WebServerService } from './http-api.js'
import { createAccessToken } from './request-gate.js'
import { createUpdateChecker } from './update-check.js'
import { hostOfficialUpdates, hostUpdateSources } from './update-sources.js'
import { writeFileAtomically } from './memories/index-io.js'
import { runningHostVersion, type HostModeInfo } from './compat/host-mode.js'

/** 仅更新模式装配需要的上下文与配置。 */
export interface UpdateOnlySurfaceOptions {
  /** 宿主上下文：路由注册与可选服务读取只用这三个面。 */
  ctx: Pick<Context, 'get' | 'effect' | 'inject'>
  /** 插件配置（令牌等）；与完整模式同一个来源。 */
  config?: Record<string, unknown>
  /** 宿主 web 服务；缺席时路由不注册，界面整页失联。 */
  webServer: WebServerService
  /** 本次启动判定的宿主模式（固定值；重启后重新判定）。 */
  host: HostModeInfo
  /** 声明给宿主的 inject 服务名，只写进挂载心跳。 */
  injects: readonly string[]
}

const message = (e: unknown): string => String((e && (e as Error).message) || e)

/** 读本插件自己的版本与 `engines.dsh`；与完整模式同一个来源。 */
function pluginMeta(): { version: string; dshRange: string | null } {
  try {
    const pkg = createRequire(import.meta.url)('../package.json') as {
      version?: unknown
      engines?: { dsh?: unknown }
    }
    return {
      version: typeof pkg.version === 'string' ? pkg.version : 'unknown',
      dshRange: pkg.engines && typeof pkg.engines.dsh === 'string' ? pkg.engines.dsh : null,
    }
  } catch {
    return { version: 'unknown', dshRange: null }
  }
}

/**
 * 当前 profile 名，仅用于拼升级命令。
 *
 * 宿主启动参数里通常带 `--profile <名>` 或 `web` / `desktop` / `headless` 子命令；都读不到时
 * 返回 undefined，`installCommand` 会把命令里的 profile 写成 `<profile>` 占位符。
 */
function profileFromArgv(): string | undefined {
  const env = String(process.env.DSH_PROFILE || '').trim()
  if (env !== '') return env
  const argv = process.argv.slice(2)
  const flag = argv.indexOf('--profile')
  if (flag !== -1 && typeof argv[flag + 1] === 'string' && argv[flag + 1] !== '') return argv[flag + 1]
  return argv.find((arg) => arg === 'web' || arg === 'desktop' || arg === 'headless')
}

/** 写挂载心跳：插件自有状态，doctor 靠它区分「没挂上」与「当前进程没加载插件」。 */
function writeMountHeartbeat(options: UpdateOnlySurfaceOptions, version: string): void {
  const file = hubPath('mount.json')
  void (async () => {
    await mkdir(dirname(file), { recursive: true })
    await writeFileAtomically(file, JSON.stringify({
      at: Date.now(),
      iso: new Date().toISOString(),
      version,
      injects: [...options.injects],
      pid: process.pid,
      hostStartedAt: Date.now() - Math.round(process.uptime() * 1000),
      mode: options.host.mode,
      hostVersion: options.host.hostVersion,
    }, null, 2) + '\n')
  })().catch((e) => {
    console.warn('[dsh-plugin-tool-management] mount heartbeat write failed: ' + message(e))
  })
}

/**
 * 装配仅更新模式：只注册版本与更新检查两个只读 op。
 *
 * 不构造任何管理服务、不注册模型工具、不跑启动期对账，也不迁移 hub 布局或清理宿主 cookie。
 *
 * @param options 宿主上下文、配置与模式判定
 */
export function applyUpdateOnly(options: UpdateOnlySurfaceOptions): void {
  const { version, dshRange } = pluginMeta()
  console.warn(
    `[dsh-plugin-tool-management] DSH ${options.host.hostVersion ?? 'unknown'} is outside the full-function range `
    + `${options.host.supportedRange}; running in update-only mode.`,
  )

  const officialUpdates = hostOfficialUpdates(options.ctx)
  const checker = createUpdateChecker({
    stateDir: hubPath(),
    current: version,
    currentEngines: dshRange,
    hostVersion: () => runningHostVersion() ?? options.host.hostVersion,
    profile: profileFromArgv(),
    ...hostUpdateSources(options.ctx),
  })
  checker.start()

  const modeFields = {
    mode: options.host.mode,
    hostVersion: options.host.hostVersion,
    verifiedVersion: options.host.verifiedVersion,
    verifiedVersions: options.host.verifiedVersions,
    supportedHostRange: options.host.supportedRange,
    installHostRange: options.host.installRange,
  }

  const handlers: Record<string, (args: any) => Promise<any>> = {
    'plugin-version': async () => ({ ok: true, version }),
    // 面板挂载前的模式判定：只读本地结果，不触发更新检查网络请求。
    'host-mode': async () => ({ ok: true, ...modeFields }),
    // 客户端 boot 会问这两个入口开关。仅更新模式不挂管理入口：斜杠命令两段都关，
    // 侧栏入口保留（它就是打开这张升级卡的入口）。写请求一律忽略，不落任何侧车。
    'slash-settings': async () => ({ ok: true, settings: { tools: false, quickPrompts: false } }),
    'sidebar-settings': async () => ({ ok: true, settings: { enabled: true } }),
    // 与完整模式同一个响应形状；只多带模式字段。网络失败也返回 ok:true + status:'unknown'。
    'update-status': async (args: any) => {
      try {
        return { ...(await checker.check(Boolean(args && args.refresh))), ok: true, ...modeFields }
      } catch (e) {
        return {
          ok: true,
          status: 'unknown',
          current: version,
          host: options.host.hostVersion,
          newest: null,
          bestCompatible: null,
          source: null,
          command: null,
          checkedAt: null,
          fromCache: false,
          error: message(e),
          ...modeFields,
        }
      }
    },
    'update-install': async (args: any) => {
      const target = String(args && args.version || '').trim()
      if (!target) return { ok: false, error: '缺少目标版本' }
      try {
        return await officialUpdates.install(target)
      } catch (e) {
        return { ok: false, error: message(e) }
      }
    },
  }

  const token = createAccessToken({ config: options.config })
  // 仅更新模式唯一允许的写操作；与完整模式同一套访问令牌门禁。
  const writeOps = new Set<string>(['update-install'])
  const noSensitive = new Set<string>()
  installHttpApi({
    ctx: options.ctx,
    config: options.config,
    webServer: options.webServer,
    handlers,
    message,
    withPatchWarnings: (result: unknown) => result,
    // 以下三项只服务路由内置的令牌 op；仅更新模式不修改宿主配置，如实返回不可用。
    tokenConfigState: async () => ({
      found: false,
      configHasToken: token.CONFIG_TOKEN !== '',
      configDisabled: token.TOKEN_DISABLED,
      envToken: token.CONFIG_TOKEN_FROM_FILE === '' && token.CONFIG_TOKEN !== '',
      pendingRestart: false,
    }),
    tokenConfigure: async () => ({ ok: false, error: '当前 DSH 版本未验证，插件处于仅更新模式，不能修改宿主配置。', code: 'update-only' }),
    CONFIG_TOKEN: token.CONFIG_TOKEN,
    TOKEN_DISABLED: token.TOKEN_DISABLED,
    TOKEN: token.TOKEN,
    tokenMatches: token.tokenMatches,
    BOOT_ID: token.BOOT_ID,
    markAccepted: token.markAccepted,
    unmarkAccepted: token.unmarkAccepted,
    WRITE_OPS: writeOps,
    SENSITIVE_OPS: noSensitive,
  })

  writeMountHeartbeat(options, version)
}
