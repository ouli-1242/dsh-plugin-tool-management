// Sync the browser half into the build output.
//
// 客户端源码拆在 src/client/*.js（按语义分片），交付时**拼回单文件** lib/client.js。
//
// 为什么必须拼：宿主的客户端契约是 `window.__ModuleLoader__.load({ id, factory })`
// 单文件注册，package.json 也只声明一个 `./client` 入口。本机 profile 里四个带 client
// 的插件（本插件 / dsh-better-sidebar / @anionex/dsh-turn-rewind / dshmarket）全是单文件，
// 所有 require 都是裸包名，**没有一处相对路径 require** —— 宿主加载器不在 node_modules
// 里，无法本地验证它支不支持相对解析，而「不改宿主机制」是硬约束。所以拆分只能发生在
// 构建期，交付物与拆分前逐字节一致。
//
// 分片之间不写 import/export：它们共享同一个 factory 作用域。拼接顺序即 SLICES 的顺序，
// 顺序错了会在求值时炸（const 的 TDZ / 未定义名），不会静默 —— 这是刻意保留的失败方式。
//
// src/client.js 已删除（它原本就是这些分片的拼接结果），本脚本是 lib/client.js 唯一的
// 生成者。没有这一步 tsc 也不会写它（src/client.js 被 tsconfig.json 排除，是浏览器 JS
// 不是宿主 TS），于是改完源码却发着旧产物 —— 正是当初产生「开关没反应」（旧 lib/client.js
// 引用了已不存在的符号）的那个失效模式。
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** 拼接顺序 = 阅读顺序：头 → 样式 → 词典 → apply（页面按导航顺序）→ 收尾。 */
const SLICES = [
  '00-prelude.js',      // 文件头注释 + ModuleLoader 注册头 + React
  '10-css.js',          // CSS：设计变量与全部 dsm-* 规则
  '20-helpers.js',      // 核心 helper：异常文案 / 样式注入 / 令牌行 / 通用小工具
  '20b-scope.js',       // 会话作用域：面板顶部下拉 + 三态开关的数据源（0.21.2）
  '21-compat-data.js',  // 兼容页的数据表与路由判定（OPERATION_LABELS / AUDIT_OP_LABELS / operationRoutes）
  '21b-api-helpers.js', // 工厂作用域：跨页错误翻译 / callApi / 同步告警 / 来源显示名
  '21c-domain-limits.js', // 工厂作用域：跨页输入预算常量
  '21d-skill-model.js', // 工厂作用域：技能域纯模型（frontmatter / 匹配 / 上传判定）
  '21e-mcp-json-model.js', // 工厂作用域：MCP JSON 导入导出的纯模型
  '22-compat-page.js',  // CompatPage：状态、工具表勾选与方案
  '22b-compat-plans.js', // CompatPage 续片：工具表方案、总览本地化与检查项
  '22c-compat-token.js', // CompatPage 续片：令牌管理弹窗与体检页主体
  '22d-compat-audit.js', // CompatPage 续片：最近改动、整机迁移与旧备份清理
  '23-export-hub.js',   // 导出枢纽 _pages（必须落在 factory 作用域）+ 交给 DICT 的那段说明
  '24-scene-model.js',  // 工厂作用域：场景 / 记忆域纯模型（显示名 / 归属 / 默认勾选 / 回收站详情）
  '25-history-model.js', // 工厂作用域：归档会话视图模型 historyView
  '30-dict.js',         // DICT：中英两份词典
  '31-memory-model.js', // 工厂作用域：记忆页视图模型 memoryView
  '42-shared-ui.js',    // 通用 helper 与弹窗原语：Modal / Notice / 列表 / 表单
  '42c-trash-modal.js', // 回收站弹窗 TrashModal 与各域分组配置
  '42d-shared-modals.js', // 共享弹窗：导入 / 导出 / 目录选择 / 保留期 / 租约浮窗
  '42b-mcp-json.js',    // MCP JSON 导入/导出弹窗（模型在 21e-mcp-json-model.js）
  '41b-mcp-page.js',    // MCPPage
  '41c-prompts-page.js', // PromptsPage
  '44-sessions.js',     // SessionsPage
  '45-scenes.js',       // ScenesPage：状态与基础回调
  '45c-scenes-editor.js', // ScenesPage 续片：场景编辑器表单与提交
  '45d-scenes-editor-ui.js', // ScenesPage 续片：档案四组的读取与编辑弹窗
  '45e-scenes-render.js', // ScenesPage 续片：进入前预览与整页渲染
  '45b-linkage.js',     // LinkageModal
  '46-subagents.js',    // SubagentsPage（含 effort 缓存）
  '47-memory.js',       // MemoryPage：状态与写操作
  '47b-memory-render.js', // MemoryPage 续片：渲染前数据整理与记忆 CRUD 弹窗
  '47c-memory-auto.js', // MemoryPage 续片：自主记忆总览与卡片
  '47d-memory-auto-style.js', // MemoryPage 续片：自主记忆设置、复习与笔记风格
  '47e-memory-page-render.js', // MemoryPage 续片：页头、预算、场景卡与整页渲染返回
  '40-apply-head.js',   // apply 开头：取词服务与宿主接线（页面经显式 props 取 t / timer）
  '40b-settings-nav-icon.js', // 设置侧栏「工具」行的图标：走官方 settings.section.icon 插槽（0.2.2 起）
  '41-mcp.js',          // 顶部更新栏 FeedbackLinks / UpdateOnlySection
  '41d-tools-section.js', // ToolsSection（设置页页签容器）
  '43-skills.js',       // SkillManagerSection
  '48-slash.js',        // 斜杠命令「工具」段的纯 helper
  '48b-slash-mount.js', // 斜杠命令挂载与菜单交互
  '49-sidebar-entry.js',// 侧栏入口（main 面板 + sidebar.panellist 那一行，兼容页那颗开关管）
  '90-apply-tail.js',   // apply 收尾（注册各页 + 导出 _pages）

]

// SLICES 是显式数组、没有 glob，所以「新增分片却忘了登记」不会报错，只会继续发旧代码 ——
// 就是上面那个失效模式换了个入口。目录内容与清单必须严格相等：多出的是漏登记，缺失的是幽灵条目。
const onDisk = readdirSync(join(root, 'src', 'client')).filter((name) => name.endsWith('.js')).sort()
const listed = [...SLICES].sort()
if (onDisk.join('\u0000') !== listed.join('\u0000')) {
  throw new Error(
    `[sync-client] src/client 目录与 SLICES 清单不一致。\n  目录：${onDisk.join(', ')}\n  清单：${listed.join(', ')}`,
  )
}

const parts = SLICES.map((name) => readFileSync(join(root, 'src', 'client', name), 'utf8'))
// 分片共享同一个 factory 作用域：ESM import/export 与相对路径 require 都不被宿主
// ModuleLoader 支持，出现即当场失败（完整依赖方向检查见 scripts/check-architecture.mjs）。
for (let i = 0; i < SLICES.length; i += 1) {
  const name = SLICES[i]
  if (/^\s*(?:import|export)\s/m.test(parts[i])) {
    throw new Error(`[sync-client] ${name} 含 import/export；客户端分片共享同一个 factory 作用域，不能写模块语法`)
  }
  if (/\brequire\s*\(\s*['"]\./.test(parts[i])) {
    throw new Error(`[sync-client] ${name} 含相对路径 require；宿主 ModuleLoader 不保证相对解析`)
  }
}
// 分片末尾不带换行（切分时按行 join），所以片间必须补一个 —— 否则上一片末行与下一片首行
// 会粘成一行（实测症状是 `…字面量只留下面那一处。    const CSS =`，`node --check` 直接报语法错）。
const eol = parts[0].includes('\r\n') ? '\r\n' : '\n'

// ── 拼接后自检（2026-10-12 加）──────────────────────────────────────────────
// 为什么要在**这里**查，而不是靠 `npm run lint` / `typecheck:client`：build 的产物就是这份
// bundle，而 `tsc` 只编译 src/*.ts、根本不解析客户端 JS —— 于是"构建通过"与"浏览器能加载"
// 是两件事。今天四次坏 bundle 全是同一处：CSS 分片整体是一个模板字符串，注释里写了一枚反引号
// 就把串从中间截断。两种后果，只有一种会被语法检查抓到：
//   · 反引号凑成奇数 → 语法不过（`node --check` 能报）；
//   · 凑成偶数 → 语法**完全合法**，但 `const CSS = "…" … 100vh - 48 …` 被当成减法，
//     CSS 变成 NaN —— 只有 tsc 的「Type 'number' is not assignable to 'string'」报得出来。
// 所以两道：先按分片查反引号数（挡住根因，报的是人话），再解析拼接结果（挡住别的语法问题）。
const cssTicks = (parts[SLICES.indexOf('10-css.js')].match(/`/g) || []).length
if (cssTicks !== 2) {
  throw new Error(
    `[sync-client] 10-css.js 里有 ${cssTicks} 枚反引号，只允许模板串首尾那 2 枚。\n`
    + '  CSS 注释里要指代标识符就用普通文字 —— 多出来的一枚会把 CSS 截断（有时语法照过、CSS 变成数字）。',
  )
}
const bundle = parts.join(eol)
try {
  new Script(bundle, { filename: 'lib/client.js' })
} catch (e) {
  throw new Error(`[sync-client] 拼接产物语法不过（lib/client.js 不会写出）：${e && e.message}`)
}

mkdirSync(join(root, 'lib'), { recursive: true })
writeFileSync(join(root, 'lib', 'client.js'), bundle)
console.log(`[dsh-plugin-tool-management] 拼接 ${SLICES.length} 个分片 -> lib/client.js（语法自检通过）`)
