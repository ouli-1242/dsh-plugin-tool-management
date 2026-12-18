# 兼容矩阵

> 本文件由 `node scripts/compat-matrix.mjs` 生成，请勿手工编辑。
>
> 插件 0.30.2 · 生成于 2026-12-18 · 验证版本 DSH `0.3.0-rc.1` / `0.3.0-rc.2` / `0.3.0-rc.3` / `0.3.0-rc.4` · 安装范围 `>=0.3.0-rc.1` · 完整功能范围 `>=0.3.0-rc.1 <0.3.1`

这张表回答一个问题：**同一个插件，装在不同版本的 DSH 宿主上，哪些能力还在、哪些已经对不上。**
它只做静态判定（读宿主安装里的官方包，看原型上的成员在不在），不启动宿主、不碰会话数据。

## 怎么读

- **已验证** —— 该宿主版本在本插件适配验证版本清单内，且这项能力在它的官方实现里存在。
- **未实测** —— 这项能力在这个宿主上存在，这个宿主也在完整功能范围内，但不在适配验证版本清单内。
  存在不等于行为一致：差一个 rc 也可能改了语义。以插件「兼容」页对**活宿主**的探测为准。
- **仅更新** —— 这个宿主在安装范围内、可以挂载，但不在完整功能范围内。插件只显示版本与
  升级入口，不装配任何管理写入；升级到适配这一代宿主的插件版本后恢复完整功能。
- **未适配** —— 这个宿主版本**不在**安装范围内；装也装不上（peer 校验会拦）。
  要跑这一代宿主，请装对应版本的插件。
- **不可用** —— 该宿主的官方实现里没有这项成员。依赖它的功能会被拒绝（写入类）或降级（读取类），
  而不是带着未知实现去改数据。
- **—** —— 这项能力只能在**活的宿主**上判定（实例字段的形状、行为试跑），静态视图不猜。
- **待确认** —— 用在「操作」表里：静态能查的要求全部齐备，但还有要求只能在活宿主上判定。
  这不是「不确定能不能用」，是「静态视图只能确认到这里」。

标了「可选」的能力缺失是**预期状态**：宿主的官方 API 本来就没有这个入口，插件会走适配器路径，
功能不受影响。所以「宿主」表的**缺失**列把可选项也数了进去（那是事实），而**结论**列只把
必需项的缺失当成问题。

**适配清单里的版本可能不在表里**：桌面版把官方包封在 `app.asar` 里，这份静态扫描读不进去，
而兼容核验也可能在别处完成。表里出现的是能被扫描到的其它安装（本地 / npx / 投影树）——
它们的结论一律按「相对适配清单差多少」给，不要因为缺了清单里的某一行就以为漏跑。

## 宿主

| DSH 版本 | 安装形态 | 安装位置 | 可挂载 | 完整功能 | 静态可查 | 缺失 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `0.3.0-rc.3`（已验证） | 本地安装 | `C:\Users\ouli\AppData\Roaming\npm\node_modules\@deepseek-ai` | 是 | 是 | 26/28 | 2 | 在适配清单内（另 2 项可选原生入口不存在，走适配器） |
| `0.2.1-rc.3` | npx 缓存 | `D:\Cache\npm\_npx\a3a60f53b42a237b\node_modules\@deepseek-ai` | **否** | **否** | 20/25 | 5 | **超出安装范围**（装不上；本版安装范围 `>=0.3.0-rc.1`） |
| `0.2.1-rc.2` | npx 缓存 | `D:\Cache\npm\_npx\50d2c97abf8f4186\node_modules\@deepseek-ai` | **否** | **否** | 20/25 | 5 | **超出安装范围**（装不上；本版安装范围 `>=0.3.0-rc.1`） |
| `0.2.0-rc.2` | npx 缓存 | `D:\Cache\npm\_npx\1e7f6d9597241db0\node_modules\@deepseek-ai` | **否** | **否** | 20/25 | 5 | **超出安装范围**（装不上；本版安装范围 `>=0.3.0-rc.1`） |

## 能力

| 能力 | 类型 | 可选 | `0.3.0-rc.3` | `0.2.1-rc.3` | `0.2.1-rc.2` | `0.2.0-rc.2` |
| --- | --- | --- | --- | --- | --- | --- |
| `workspace.read-state` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.read-table` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.index-shape` | read |  | — | 未适配 | 未适配 | 未适配 |
| `workspace.read-header` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.enqueue` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.set-state` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.index-header` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.archive-native` | write | 可选 | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.unarchive-native` | write | 可选 | 已验证 | 未适配 | 未适配 | 未适配 |
| `workspace.batch-native` | write | 可选 | 不可用 | 未适配 | 未适配 | 未适配 |
| `workspace.delete-native` | delete | 可选 | 不可用 | 未适配 | 未适配 | 未适配 |
| `sessions.detach-live` | delete |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `sessions.cold-announce` | delete |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `sessions.live-access` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `persistence.list` | read |  | — | 未适配 | 未适配 | 未适配 |
| `persistence.transcript-locate` | delete |  | — | 未适配 | 未适配 | 未适配 |
| `persistence.transcript-read` | read | 可选 | — | 未适配 | 未适配 | 未适配 |
| `projection.write` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `projection.table-delete` | delete |  | — | 未适配 | 未适配 | 未适配 |
| `projection.cached-title` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `projection.delete-native` | delete | 可选 | — | 未适配 | 未适配 | 未适配 |
| `settings.document-path` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `fs.patch-io` | write |  | — | 未适配 | 未适配 | 未适配 |
| `preset.roster-surface` | read |  | — | 未适配 | 未适配 | 未适配 |
| `agentPreset.register` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `tools.restrict-method` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `agent.created-event` | read |  | — | 未适配 | 未适配 | 未适配 |
| `connection.admit` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `subagents.runtime` | write |  | — | 未适配 | 未适配 | 未适配 |
| `llm.model-catalog` | read |  | — | 未适配 | 未适配 | 未适配 |
| `llm.prepare-call` | read |  | — | 未适配 | 未适配 | 未适配 |
| `approval.effective-policy` | read |  | — | 未适配 | 未适配 | 未适配 |
| `tools.schema-list` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `skills.register-provider` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `agents.list` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `pluginInventory.list` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `webServer.register` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `sandboxPolicy.resolve` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `tools.get-method` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `tools.guard-dispatch` | write |  | 已验证 | 未适配 | 未适配 | 未适配 |
| `tools.mcp-resource-args` | read |  | — | 未适配 | 未适配 | 未适配 |
| `systemPrompt.mcp-section` | read |  | 已验证 | 未适配 | 未适配 | 未适配 |

## 操作

一项操作可用，意味着它需要的**每一项**能力都齐备 —— 插件不会从「部分可用」悄悄滑进另一条路由。
「原生」是宿主自己的入口；「适配器」是插件在宿主公开成员上拼出来的等价路径。

| 操作 | `0.3.0-rc.3` | `0.2.1-rc.3` | `0.2.1-rc.2` | `0.2.0-rc.2` |
| --- | --- | --- | --- | --- |
| archive | 可用（原生） | 未适配 | 未适配 | 未适配 |
| unarchive | 可用（原生） | 未适配 | 未适配 | 未适配 |
| batch | 可用（适配器） | 未适配 | 未适配 | 未适配 |
| delete | 待确认 | 未适配 | 未适配 | 未适配 |
| list | 待确认 | 未适配 | 未适配 | 未适配 |

「待确认」的来由：delete 卡在 `persistence.list`、`persistence.transcript-locate`、`projection.table-delete`；list 卡在 `workspace.index-shape`、`persistence.list`。这几项读的是活实例上的字段与行为，静态视图看不到。

## 复现

```bash
node scripts/compat-matrix.mjs             # 重新生成本文件
node scripts/compat-matrix.mjs --dry-run   # 只打印到终端，不写文件
node scripts/doctor.mjs                    # 只看当前这台机器的宿主（含活宿主探测）
```

本脚本在 `mkdtemp` 出来的临时 `DSH_HOME` 下运行，每个宿主单独一个子进程，
只读宿主安装目录，**不读写真实的 `~/.dsh`**。找不到任何宿主时它会原样保留本文件并退出 1 ——
一份过期的表比没有表更糟。
