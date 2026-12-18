// 模型工具注册包装：统一加采纳遥测，保持与宿主 defineTool 完全一致的签名。
import { defineTool as hostDefineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'

/** 模型工具注册包装的依赖：采纳遥测入口（可能晚于注册就绪）。 */
export interface ToolRegistrationDeps {
  noteToolUse(): ((toolName: string, agent: unknown) => void) | null
}

/** 模型工具注册面。 */
export interface ToolRegistration {
  defineTool: typeof hostDefineTool
}

/** 创建带采纳遥测的工具注册包装。 */
export function createToolRegistration(deps: ToolRegistrationDeps): ToolRegistration {
/**
 * 采纳遥测：把每个工具包一层，模型一调就记一笔"哪个域被伸手了"（见 context-inject 的
 * `noteToolUse`）。计数在宿主工具对象之外，所以**参数校验失败也算**——我们要测的是
 * "模型知不知道有这个域、会不会去用"，不是"调用写得对不对"。
 *
 * 只统计本插件自己的工具，不走 `tools/result` 这类宿主事件：事件的作用域语义一旦变化，
 * 遥测会静默变成 0，而 0 恰好会被读成"模型从来不用"——一个假结论比没有结论更糟。
 * 包自己的工具是确定性的：工具在，观测就在。
 */
const trackAdoption = (def: ToolDefinition): ToolDefinition => {
  const name = String((def as { name?: unknown }).name ?? '')
  const run = (def as { execute?: unknown }).execute
  if (name === '' || typeof run !== 'function') return def
  return {
    ...def,
    async execute(args: unknown, exec: unknown) {
      try {
        const note = deps.noteToolUse()
        if (note !== null) note(name, exec && (exec as { agent?: unknown }).agent)
      } catch { /* 遥测绝不能影响工具 */ }
      return (run as (a: unknown, e: unknown) => unknown)(args, exec)
    },
  } as ToolDefinition
}
/**
 * 与宿主 `defineTool` **同签名的**本地包装。
 *
 * 为什么用同名遮蔽而不是逐个改 14 个注册点：采纳遥测必须覆盖**每一个**域工具，
 * 漏一个就得到"这个域从来没用过"的假结论。遮蔽 import 让"新加工具自动被统计"成为
 * 默认，而不是靠后来者记得手动加。
 *
 * 类型上刻意**不重写签名**，而是把箭头函数断言成 `typeof hostDefineTool`：宿主签名带
 * `const S/O` 类型参数，照着写一遍会让 TS 在每个调用点上多展开一层 `InferObject<S, ?>`，
 * 直接撞 "Excessive stack depth comparing types"。断言成宿主自己的类型之后，
 * 14 个调用点的参数表推断与改造前**完全一致** —— 宿主改签名时该报错的地方照旧报错；
 * 包装体本身只是转发（参数收 `unknown`、原样交给宿主），不参与推断，也就没有可失效的类型。
 */
const hostDefineToolAny = hostDefineTool as unknown as (options: unknown) => ToolDefinition
const defineTool = ((options: unknown): ToolDefinition =>
  trackAdoption(hostDefineToolAny(options))) as unknown as typeof hostDefineTool

  return { defineTool }
}
