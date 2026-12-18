# 模块边界

本文记录仓库的目录职责、依赖方向与构建期门禁。改动模块结构前先读这里；门禁失败时按规则修依赖，不要放宽脚本。

## 目录职责

| 路径 | 职责 |
| --- | --- |
| `src/index.ts` | 唯一的装配根：读取配置、构造各域服务、注册 HTTP op / 模型工具 / 客户端入口 |
| `src/compat/` | 宿主兼容底座：版本范围、能力探测、宿主契约清单、仅更新模式判定 |
| `src/runtime/` | 宿主运行期接线：写锁、作用域解析、注入快照、工具注册、存储体检 |
| `src/ops/` | HTTP / op 层：校验参数、调用域服务、格式化回执；含 `state-doctor` |
| `src/*/`（`mcp/` `skills/` `memories/` `subagents/` `prompts/` `scope/` `scenes/` `sessions/` `linkage/` `evolution/` `tools/`） | 各业务域的实现与纯逻辑；纯函数尽量与 I/O 分离，便于单测 |
| `src/tools/` | 模型工具的薄适配层，按域分文件，统一经 `tools/deps.ts` 取依赖 |
| `src/storage-schema.ts` | 版本化侧车文档：显式迁移、未来版本拒读、文件迁移备份与失败回滚 |
| `src/observability.ts` | 结构化日志格式（JSON Lines：`ts` / `level` / `code` / `event` / `detail`） |
| `src/diagnostics.ts` | 只读诊断包纯文本拼装，字段白名单 |
| `src/client/` | 浏览器端分片源码，构建期按 `scripts/sync-client.mjs` 的 `SLICES` 顺序拼成单文件 `lib/client.js` |
| `scripts/` | 构建同步、架构 / 依赖 / 宿主口径 / 严检 / 性能门禁与仓库自检 |

## 依赖方向（由 `scripts/check-architecture.mjs` 强制）

1. `src/index.ts` 是装配根；其他任何模块不得 import 它。
2. `src/compat/` 是底座：不得依赖 `ops/`、`runtime/`、`tools/`、`mcp/`、`memories/`、`evolution/`、`client/` 与装配根。
3. `src/runtime/` 与 `src/ops/` 不得依赖客户端。
4. `src/tools/` 不得直接依赖 `src/ops/`。
5. 业务域之间只走已存在的显式依赖；需要共享的纯函数提取到无 I/O 的共享模块，而不是反向引用上层。

运行时循环依赖由 `scripts/dep-graph.mjs` 扫 `lib/**/*.js` 的 import 边保证为零（type-only 边在编译产物中已被擦除）。

## 客户端分片约束

- 所有分片共享同一个 factory 作用域，**不得写 `import` / `export`**，也不得 `require` 相对路径。
- `require` 只允许宿主 ModuleLoader 提供的包：`react`、`react-dom`、`react-dom/client`。
- 新分片必须在 `scripts/sync-client.mjs` 的 `SLICES` 登记；目录与清单不一致会直接让构建失败。
- 页面组件放在 factory 作用域，通过显式 props 取用 `t` / `timer` 等接线能力；`apply` 作用域只保留宿主接线与挂载。
- 共享弹窗与通用 UI 原语（`Modal` / `TokenGateNotice` 等）在 factory 作用域，调用方显式传 `t`。

## 构建与门禁

`npm run build` 顺序执行：

1. `tsc -p tsconfig.json`（后端编译到 `lib/`）
2. `node scripts/check-architecture.mjs`（源码依赖方向与客户端分片边界）
3. `node scripts/dep-graph.mjs`（产物运行时无循环依赖）
4. `node scripts/sync-client.mjs`（校验分片清单 / 语法 / CSS 反引号并拼接 `lib/client.js`）
5. `node scripts/sync-profile.mjs`（同步到本机 profile；构建产物硬链接，其余复制）

常用独立检查：

- `npm run typecheck:client`：客户端 `checkJs`（`strict` + `noUncheckedIndexedAccess`）
- `npm run check:strict`：后端全仓 `noUncheckedIndexedAccess` 零错误
- `npm run check:host-sync`：`package.json`、兼容范围常量、文档三者同源
- `npm run check:perf`：纯函数热路径基准与回归阈值
- `npm run check:host`：宿主依赖、兼容 doctor（含存储体检）、宿主口径同步

## 测试边界

- 测试只钉纯函数不变量、文件系统契约与宿主契约（`test/*.test.mjs`，`node --test`）。
- 不新增针对具体界面文案或某次故障的界面测试；界面验收交给真实环境。
- `test/contracts.test.mjs` 与 `test/client-exports.test.mjs` 按仓库规则不作为本地阻塞项。
