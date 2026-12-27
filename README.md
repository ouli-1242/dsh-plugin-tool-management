<p align="center">
  <img src="docs/images/banner-zh.png" alt="工具管理 — 一套场景，换掉整套环境" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-plugin-tool-management"><img src="https://img.shields.io/npm/v/dsh-plugin-tool-management?logo=npm&color=cb3837&style=flat-square" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT"></a>
  <img src="https://img.shields.io/badge/DSH-0.4.0-4f7cf7?style=flat-square" alt="DSH 0.4.0">
  <a href="https://github.com/ouli-1242/dsh-plugin-tool-management"><img src="https://img.shields.io/badge/GitHub-ouli--1242-181717?logo=github&style=flat-square" alt="GitHub"></a>
</p>

<p align="center">
  <a href="https://dsh.market/"><img src="https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg" height="20" alt="DSH Market"></a>
  <a href="https://awesome-dsh-plugin.com"><img src="https://img.shields.io/badge/awesome--dsh--plugin-%E5%B7%B2%E6%94%B6%E5%BD%95-3fb950?style=flat-square" alt="awesome-dsh-plugin"></a>
  <a href="https://dshfind.com/zh/plugins/ouli-1242/dsh-plugin-tool-management"><img src="https://dshfind.com/api/badge/ouli-1242/dsh-plugin-tool-management?lang=zh" alt="dshfind"></a>
  <a href="https://github.com/0xsline/awesome-deepseek-harness"><img src="https://img.shields.io/badge/0xsline-%E5%B7%B2%E6%94%B6%E5%BD%95-3fb950?style=flat-square" alt="0xsline"></a>
</p>

<p align="center">
  <b>简体中文</b> · <a href="README_EN.md">English</a> · <a href="CHANGELOG.md">更新日志</a>
</p>

DeepSeek Harness 的 MCP、技能、子智能体、提示词、记忆与归档会话，都收在一个面板里。把它们配成一套，就是**场景**——点一下整套切换，退出按快照还原。

```sh
dsh plugin --profile web add dsh-plugin-tool-management@latest      # 浏览器版
dsh plugin --profile desktop add dsh-plugin-tool-management@latest  # 桌面版
```

装完浏览器硬刷新（Cmd/Ctrl+Shift+R）或重启桌面应用，打开 **设置 → 工具管理**。桌面版先打开过一次应用并完全退出，再执行命令；装到的不是最新版，多半是镜像延迟或 pnpm 的 `minimumReleaseAge`，改用确切版本号（`@0.X.X`）即可绕开。

---

## 核心亮点

<table>
<tr>
<td width="33%" valign="top"><b>一键换场景</b><br>每个场景存一份完整档案：MCP、技能、子智能体、记忆、快捷提示词、提示词预设、模型工具表。进入即整套切换，退出按快照还原。</td>
<td width="33%" valign="top"><b>在对话里控制</b><br>打 <code>/</code> 打开「工具」段：进出场景、启停六个域，点一下直接生效。菜单不关，输入框也不留命令字。</td>
<td width="34%" valign="top"><b>三种作用域</b><br>全部全局 / 按工作区 / 按会话。默认每个对话各一份设置——同一个项目里的两个对话，可以同时跑两套环境。</td>
</tr>
<tr>
<td valign="top"><b>Agent 反向控制</b><br>24 条模型工具：列、读、建、改、删、启停、进场景、派子智能体、配置联动分组。写操作弹确认卡；关掉的工具不在 schema 里，模型完全看不到。</td>
<td valign="top"><b>兼容页是总控台</b><br>版本与能力体检、访问令牌、生效层级、注入域开关、模型工具表、侧栏入口，都在这一页。</td>
<td valign="top"><b>一个面板，八个页签</b><br>场景 / MCP / 技能 / 子智能体 / 提示词 / 记忆 / 会话 / 兼容，不再在六处设置之间来回找。</td>
</tr>
</table>

## 演示

<video controls width="100%" src="https://github.com/user-attachments/assets/ff3111c3-4228-45b7-9e28-b85dc60fb6b3"></video>

播放器起不来（登录态偶发被浏览器 CSP 拦）？[点此直接看同一个文件](https://github.com/user-attachments/assets/ff3111c3-4228-45b7-9e28-b85dc60fb6b3)。

画面里每个界面都是真机截图，没有重画的 UI。

背景音乐：Kevin MacLeod「Limit 70」，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。

## 界面

|                                                                       |                                                                           |
|:---------------------------------------------------------------------:|:-------------------------------------------------------------------------:|
| <img src="docs/images/1.png" alt="场景" width="100%"><br>**场景**     | <img src="docs/images/2.png" alt="MCP" width="100%"><br>**MCP**           |
| <img src="docs/images/3.png" alt="技能" width="100%"><br>**技能**     | <img src="docs/images/4.png" alt="子智能体" width="100%"><br>**子智能体** |
| <img src="docs/images/5.png" alt="提示词" width="100%"><br>**提示词** | <img src="docs/images/6.png" alt="记忆" width="100%"><br>**记忆**         |
| <img src="docs/images/7.png" alt="会话" width="100%"><br>**会话**     | <img src="docs/images/8.png" alt="兼容" width="100%"><br>**兼容**         |

## 三种作用域

默认每个对话各一份设置。在**兼容页 → 生效层级**切换一次，整个面板和模型工具都跟着这一层走：

|                | 全部全局                 | 按工作区               | 按会话（默认）         |
|:-------------- |:------------------------ |:---------------------- |:---------------------- |
| **谁共用一套** | 所有对话                 | 同一工作区的对话       | 每个对话各自一份       |
| **适合**       | 一个人一台机器，处处一致 | 一个项目一套环境       | 同一项目并行不同任务   |
| **切走会丢吗** | —                        | 不删记录，调回来即恢复 | 不删记录，调回来即恢复 |

面板顶部那条选择器可以切到某个对话或工作区，直接看它自己的那份设置；锁着的时候解锁口也在那一行。同一层里，每个开关按 **本层改过 > 进入的场景 > 创建时快照 > 全局** 取最上面有话说的一层。

场景在三种粒度下都能用。按会话时，A 对话进「编程」、B 对话留在「写作」，各自的 MCP、技能、人设互不干扰。

## 功能

<table>
<tr><th width="15%" align="left">页签</th><th align="left">做什么</th></tr>
<tr><td><b>场景</b></td><td>把整套环境存成档案，一键进入 / 退出；可锁定防误改，可绑定提示词预设与模型工具表方案；页头「联动」可把多条配置绑成一组同步开关；删除时连同记忆进回收站。</td></tr>
<tr><td><b>MCP</b></td><td>与官方同源管理服务器（默认写官方服务器行，Connectors 开启时两边可见可改），支持逐工具开关、写备注、导入导出与查看上次工具清单。</td></tr>
<tr><td><b>技能</b></td><td>按来源分组，启停 / 移除 / 导入 / 编辑；同名技能标出谁在生效，外部目录只读。</td></tr>
<tr><td><b>子智能体</b></td><td>一个人设一个 <code>.md</code>，可派活、限工具、选模型；跑完只回结果，不占你的会话记录。</td></tr>
<tr><td><b>提示词</b></td><td>多套 <code>AGENTS.md</code> 一键应用 / 取消应用，保留 5 代备份；快捷提示词从 <code>/</code> 直接贴进输入框。</td></tr>
<tr><td><b>记忆</b></td><td>分全局 / 工作区 / 场景三层，<code>.md</code> 正文自动进上下文；导入导出、回收站、注入预算（记忆域 256 KiB，手写与自主记忆共用；技能 / MCP / 子智能体按条目数、提示词 64 KiB 各自独立）。</td></tr>
<tr><td><b>会话</b></td><td>按项目分组归档，可搜索、批量恢复；能导入 Claude Code / Cursor / Codex 的记录，导出 Markdown / JSONL。</td></tr>
<tr><td><b>兼容</b></td><td>版本与能力体检、访问令牌、生效层级、注入开关、模型工具表、侧栏入口、清理旧备份。</td></tr>
</table>

### 自主记忆

默认关闭。打开后，agent 会把值得跨会话保留的长期记忆记下来；**学的时候直接在对话里问你要不要加、加到哪一层**。

> **实验性功能**：行为与界面仍在调整，遇到问题欢迎[提 issue](https://github.com/ouli-1242/dsh-plugin-tool-management/issues)。

- **两个独立开关**：全局 / 本工作区各自开关，可都开或只开一层；学习与注入都跟随它们，只开一层时卡片只列那一层。记忆页把自主记忆收在一张卡里：卡内先列全局一节，再按工作区分节；开关只决定哪几层注入。
- **四类长期记忆，不按时间过期**：每条记忆带一个类型（用户画像与偏好 / 协作规则 / 项目背景 / 外部入口），可在编辑弹窗里修改；不再有 30 天保质期与待复核提醒。
- **索引常驻、正文按需读**：每层上下文只放一行索引（最多 32 条、4 KiB），相关时由 agent 用记忆读取工具读全文；写入时用稳定 `slot` 标识同一主题，重复出现会合并并累计跨会话观察。
- **原话免确认与待确认池**：默认新条目弹卡选层；打开「原话免确认」后只有逐字命中你原话的长期规则免弹卡生效，模型推断与后台复习摘要一律进「待确认」池（不注入），在 2 个以上不同会话复现后由自动整理转正，14 天未再出现自动移入回收站。
- **自动整理（Dream）**：空闲时后台合并重复、改写模糊措辞与相对日期、清理一次性任务状态、把跨会话复现的待确认条目转正；只处理自主记忆，绝不改你手写的记忆。设置里可「立即整理」并一键撤销上次整理。
- **证据分三档，卡片可改措辞**：逐字命中你的原话 / 你看过原文点过确认 / agent 自己推断，模型不能自报；卡片只用正文语言，写下的想法会退回模型重写后再问；已经在用户记忆里说过的事不再另记一份。
- **两条注入消息，预算按域独立**：全局自动记忆并进「常驻记忆」那段，本工作区自动记忆与手写的工作区记忆合成「工作区记忆」那段；新增一条只重发对应那一段。记忆域 256 KiB，手写记忆与自主记忆在该域内共用；技能 / MCP / 子智能体按条目数、提示词 64 KiB 各自独立。记忆域超限时按「工作区自主 → 全局自主 → 工作区记忆 → 场景记忆 → 全局记忆」整条让位，段尾列出未注入的条目，页头预算转红。
- **停用、否决、删除与维护**：行内开关只拨「暂不注入」；⋯ 菜单的「否决」把正文移进统一回收站（不写墓碑），「删除」进回收站并写 30 天墓碑；维护扫描每天最多一次，清理超期的待确认条目与 30 天前的 episode 文件，不删生效中的记忆正文。

## 让 Agent 管这个插件

共 **24 条模型工具**：列清单、读正文、新建、修改、删除、启停、进出场景、应用提示词、派子智能体、配置联动分组。其中 23 条可在工具表逐条开关，`memory_manager_note` 跟随自主记忆总开关。

- **默认只发 5 条**（`tool_manager_switch` / `memory_manager_get` / `memory_manager_remember` / `skill_manager_read` / `subagent_manager_run`），18 条手动开关默认关着；`memory_manager_note` 另跟随总开关，关闭时 5 条、打开时 6 条。关掉不是藏起来，是**根本没进 schema**——模型看不到，也调不到。
- **按层生效**：模型默认只改当前这一层，回执会说清写的是哪一层；带 `scope: "global"` 才动全局。
- **写操作有确认卡**：停机、删除、开关落到机器级等都会先问一句；恢复动作（重启 / 还原 / 取消应用）不拦。会话处于「完全权限」审批策略（`never`）时不会弹卡，需要确认的写操作会被宿主直接拒绝；可恢复动作照常放行。
- **逐条可开关**：兼容页的「模型工具表」按层调整，23 条全开约 6k token/轮；可以按任务存成不同方案，跟场景一起切。
- **关掉的模型自己能开**：常驻的那条 `tool_manager_switch` 能列出这个对话关着的工具（名字 + 用途 + ≈token）并按需打开 —— 用户说「进入某个场景」而场景工具恰好关着时，模型有路走，不用回头找用户。

## 兼容页

不只是版本号：

- **体检与升级**：宿主版本、这一轮实际加载的插件版本、每个动作走原生 / 适配 / 不可用及原因，页头「重新检测」可原地复核；官方支持直接更新时可用「立即更新」一键升级插件。
- **升级差异**：事件名、会话目录布局、补丁方言、MCP 配置键与工具参数表、提示词段排序位、客户端界面槽位、官方技能资产等宿主契约的 canary 逐项列出；超出 peer 范围的包直接进阻塞项（逐包版本仍在 `compat-status` 与 doctor 里可查）。
- **访问令牌**：设置 / 关闭 / 修改 / 删除；写操作与明文密钥都走它。
- **生效层级**：全部全局 / 按工作区 / 按会话，一键切。
- **注入**：七个域的开关（全局记忆与工作区记忆在界面上合并为一颗）、极简模式兜底注入、技能 / MCP / 子智能体的目录上限（超出的折叠为一行，描述字符数也可配）、斜杠命令两段入口、侧栏入口。
- **模型工具表**：23 条逐条可见性，另有 `memory_manager_note` 跟随自主记忆总开关；按层保存方案。
- **维护**：清理旧备份、功能总览、最近改动。

<details>
<summary><b>数据落在哪 · 安全边界</b></summary>

| 内容                                        | 位置                                                              |
|:------------------------------------------- |:----------------------------------------------------------------- |
| MCP 服务器定义                              | 当前档案 `cordis.patch.yml`（官方服务器行 / manager 配置）· `~/.dsh/cordis.patch.yml`（旧补丁行） |
| 技能策略 / 自定义目录                       | `~/.dsh/tool-management/skills-state.json`                        |
| 技能 / 记忆 / 人设 / 预设                   | `~/.dsh/tool-management/{skills,memories,subagents,prompts}/`     |
| 记忆索引 / 场景 / 档案                      | `~/.dsh/tool-management/memories-index.json`                      |
| 回收站（技能 / 记忆 / 人设 / 预设 / 场景）  | `~/.dsh/tool-management/trash/<域>-trash/`                        |
| 归档账本 / 保留期                           | `~/.dsh/tool-management/history-*.json`                           |
| MCP 侧车（停用表 / 已知工具 / 备注 / 设置） | `~/.dsh/tool-management/mcp-*.json`                               |
| 注入设置（注入域开关 · 目录上限）           | `~/.dsh/tool-management/inject-settings.json`                     |
| 模型工具表 / 作用域覆盖                     | `~/.dsh/tool-management/tool-table.json` · `scope-overrides.json` |
| 运行日志 / patch 备份                       | `~/.dsh/tool-management/tool-management.log` · `backups/`         |

- **写入范围**：技能源文件只读；官方来源的 MCP 改动经官方 `configEditor` / `pluginManager` 落到档案配置，旧补丁行仍只改上面两份 patch（各留 5 份备份）；提示词「应用」会覆盖宿主读的 `~/.dsh/AGENTS.md`（原文留在 hub 内）；桌面版启动时清掉 10 分钟前的 `dsh-auth-*` cookie。
- **令牌**：设置后所有写操作与明文密钥都要 `x-dsh-token`；界面填一次后存在浏览器 localStorage、与本次启动绑定（重启要重填），明文查看仍要令牌。
- **进程级边界靠令牌**：写接口默认由宿主的浏览器鉴权把关；宿主栅栏缺席时退回只查回环地址的本地判定，本机其它进程即可直连——配了访问令牌才有进程级这道门。
- **磁盘上是明文**：打码只发生在界面。MCP 的 `env` / `headers` 明文值与插件的 `token` 会写进配置文件（写成 `${credential:...}` 引用的除外），旧补丁备份也不加密。令牌门禁管不到磁盘读取，防线是文件权限。
- **删除可找回**：技能 / 记忆 / 人设 / 提示词 / 场景的删除都进回收站（会话永久删除除外），可设保留期自动清理（默认永久保留）。

</details>

## 常见问题

| 现象                  | 解决                                                                                        |
|:--------------------- |:------------------------------------------------------------------------------------------- |
| 装完没有页面          | 硬刷新浏览器；还不行就重启 DSH。                                                            |
| 模型调不到某条工具    | 兼容页 →「模型工具表」，先选对当前对话 / 工作区（出厂默认关着 18 条手动开关；`memory_manager_note` 另看自主记忆总开关）。面板和脚本不受影响。 |
| 升级 DSH 后动作不可用 | 兼容页看降级原因；`node scripts/doctor.mjs`，再 `node scripts/host-deps.mjs --fix`。        |
| 版本对不上            | 安装范围是 DSH **>=0.4.0-rc.1**；完整功能只覆盖 **0.4.0** 这一代（`>=0.4.0-rc.1 <0.4.1`）。更新的 DSH 上插件会挂载为「仅更新」模式，用右上角升级键装适配版本后恢复；`0.3.0` 宿主装 0.30.2，`0.2.3` 宿主装 0.23.0，`0.2.2` 装 0.22.8，`0.2.2-rc.1` 装 0.22.5，更早装 0.21.x。 |
| 重复 MCP 页签         | 删掉 `cordis.patch.yml` 里的旧 loader 行，再重启。                                          |
| 改坏配置 DSH 起不来   | 从 `~/.dsh/tool-management/backups/` 取最近的 `cordis.patch.yml.*.bak-*` 覆盖回去。         |

完整排查手册见 [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)。

## 文档

| 文档                                                  | 什么时候看                                                       |
|:----------------------------------------------------- |:---------------------------------------------------------------- |
| [故障排查](docs/TROUBLESHOOTING.md)                   | 装完没页面、重复页签、升级后动作不可用、侧车损坏                 |
| [架构](docs/ARCHITECTURE.md)                          | 内容怎么进模型、同一个开关为什么两个对话不一样、改完落到哪个文件 |
| [兼容矩阵](docs/COMPATIBILITY.md)                     | 各 DSH 版本的能力矩阵（已验证 / 未实测 / 不可用）                |
| [更新日志](CHANGELOG.md)                               | 每一版改了什么                                                   |

## 开发

```bash
npm install
npm run build        # tsc + 同步客户端
npm test             # 构建 + i18n + 契约测试
npm run doctor       # 宿主兼容体检
```

`lib/` 不入版本库，克隆后先 `npm run build`；改完重启 `dsh web` 才生效。运行时依赖是 `fflate`、`js-yaml` 与 `semver`（构建产物里是静态 import，缺任一个插件不会加载），`@deepseek-ai/*` 一律用宿主那份。

## 许可证

MIT
