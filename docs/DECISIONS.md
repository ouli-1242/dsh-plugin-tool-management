# 关键决策记录

按主题记录已经生效、会影响后续改动的决定与原因。每条只写结论和约束；实现细节在代码注释里。

## 客户端形态：构建期分片拼成单文件

**决定**：客户端源码拆在 `src/client/*.js`，构建期由 `scripts/sync-client.mjs` 按 `SLICES` 拼成单个 `lib/client.js`，不引入打包器，分片内不写模块语法。

**原因**：宿主客户端契约是单文件 `window.__ModuleLoader__.load({ id, factory })`，且加载器对相对路径解析没有保证。单文件内所有分片共享同一个 factory 作用域，顺序即依赖顺序；语法 / 反引号 / 清单一致性在构建期直接失败。

**约束**：页面与共享组件放 factory 作用域并经显式 props 取 `t`、`timer` 等接线；不要为了少传参数回到隐式闭包共享。

## 宿主兼容：两层范围 + 已验证清单

**决定**：`EXPECTED_PEER_RANGE` 管安装 / 挂载（上界开放），`SUPPORTED_HOST_RANGE` 管完整功能（只覆盖已验证代际）；已验证宿主版本记在 `VERIFIED_HOST_VERSIONS`。安装范围三处同源（常量、`engines.dsh`、11 个 `@deepseek-ai/dsh-*` peer），不用 `^`。`scripts/check-host-sync.mjs` 在 `check:host` 与发布前检查里核对同源与作用域关系。

**原因**：开放上界让新宿主仍能挂载并显示更新入口；完整功能范围防止未验证宿主执行管理写操作；清单避免把同代较早 rc 误判成不可用。

**约束**：改范围或追加已验证版本时同步常量、`package.json`、`docs/HOST-ADAPT.md`，必要时重生成 `docs/COMPATIBILITY.md`。

## 数据与侧车：显式版本、未来拒绝、迁移可回滚

**决定**：版本化侧车统一走 `src/storage-schema.ts`。旧版本按登记的迁移步骤升到当前版本；比当前版本新的文档直接拒绝，读侧降级、写侧拒绝覆盖、`repair` 不隔离；文件迁移先写 `.pre-migrate.bak`，主文件写失败时尝试把原文放回并上报 `rollback`。

**原因**：把新版本数据当脏数据夹一遍再写回会静默抹掉新字段；迁移中途失败若留下半截文件，比不迁移更糟。

**约束**：新增字段改动版本号并注册迁移步骤；不要绕过 `parseVersionedJson` / `migrateSidecarFile` 直接对新增版本化侧车做 `JSON.parse` 后写回。

## 索引与安全边界：fail-closed 与只读体检

**决定**：记忆索引解析失败或读取失败时写侧拒绝落盘（解析失败改名留存并写隔离标记，读失败只标记不动文件）；存储体检（`src/runtime/storage-health.ts`）只读检查 hub 权限、`.write.lock` 占用 / 失效 / 损坏与侧车可读性，结果分别进入 `state-doctor`、诊断包与 `scripts/doctor.mjs`。

**原因**：轮询读 op 触发的整份写入曾可能用空索引覆盖用户配置；读失败常是瞬时占用，改名会把可恢复故障升级成数据丢失。体检独立成只读层，才能同时服务界面自检与命令行诊断而不改动现场。

**约束**：`state-doctor` 与存储体检不写文件、不替用户清旧锁；锁的超时与陈旧判定只在写路径发生。

## 结构化日志与诊断包

**决定**：插件日志写 JSON Lines，包含 `ts`、`level`、`code`、`event`、`detail`；诊断包是白名单字段的纯文本，不含秘密与正文。

**原因**：可过滤、可复制粘贴给 issue；白名单避免日后新增字段时无意泄漏。

**约束**：新增日志走 `pluginLog()` 与 `formatStructuredLog()`；新增诊断信息只进入 `DiagnosticsInput` 并同步更新输出与测试。

## 测试与门禁

**决定**：测试覆盖纯函数不变量、文件系统契约与宿主契约；不写文案耦合的界面场景测试。后端全仓 `noUncheckedIndexedAccess` 由 `check-strict` 钉住；客户端 `checkJs` 开 `strict` + `noUncheckedIndexedAccess`；架构方向、运行时依赖环、客户端分片边界、宿主口径同步与纯函数基准各自有独立脚本并接入构建 / 发布前检查。

**原因**：界面文案易变，复刻某次故障的假 React 测试维护成本高于收益；纯函数与 FS 契约稳定且能真正挡住数据损坏与边界回归。依赖方向与循环在 ESM 产物上可能延迟到某条路径才炸，必须构建期静态拦截。

**约束**：新增热路径纯函数时把基准加进 `scripts/bench.mjs` 并说明阈值来源；不要为让检查通过而放宽规则。
