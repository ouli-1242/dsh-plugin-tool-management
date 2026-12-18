// 技能文件级操作：新建、更新、读取详情与附件清单（只写插件自己的可写根）。
import { promises as fs } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { entryPath, renameWithRetry, temporaryPath } from "./core-util.js";
import type { CreateSkillResult, FailureResult, LogFn, RootInput } from "./core-types.js";
import { parseSkillDoc, toKebab, unquote } from "./frontmatter.js";
import { entryOf, writeFileAtomically } from "./manager-state.js";
import { checkedWritableRootDefinition, safeExistingEntryPaths } from "./skill-trash.js";
import { projectRoots, readonlyError, rootByKey, rootDefinition } from "./skill-roots.js";
import { KEBAB_RE, normalizeUploadPath, uploadError, writeUploadedEntries } from "./upload-pipeline.js";
import { visibleEntryForRoot } from "./entry-lookup.js";

function yamlString(value: unknown): string {
  return JSON.stringify(String(value));
}

/** 新建技能入参。 */
interface CreateSkillInput {
  name: unknown;
  description?: unknown;
  body?: unknown;
  form?: unknown;
  /** 随技能一起落盘的附件（`{ path, data(base64) }[]`），只有 bundle 形态收 —— 见 `createSkill`。 */
  files?: unknown;
}

/** 新建技能选项。 */
interface CreateSkillOptions {
  root?: RootInput;
}

/** 新建一条技能，按落点写到对应根下。 */
export async function createSkill(
  input: CreateSkillInput,
  log: LogFn | undefined,
  options: CreateSkillOptions = {},
): Promise<CreateSkillResult | FailureResult> {
  // 默认落点是「DSH 技能目录」。hub（`tool-management/skills/`）只服务
  // 「导入技能」功能 —— 那边走
  // `skillCreateRootPath()`，不经这里。调用方显式传 options.root（如项目根）时仍以调用方为准。
  const requestedRoot = Object.prototype.hasOwnProperty.call(options, "root")
    ? options.root
    : rootByKey("dsh") || rootByKey("hub");
  const definition = await checkedWritableRootDefinition(requestedRoot);
  if (definition && definition.ok === false) return definition;
  if (!definition) {
    // 区分「来源根本不存在」与「来源存在但只读」：旧实现两种都回
    // 「该技能来源不允许启用或停用」，创建失败时这条提示既指错动作又指错原因。
    if (!rootDefinition(requestedRoot)) {
      return {
        ok: false,
        code: "error.root.unknown",
        params: { root: String(requestedRoot == null ? "" : requestedRoot) },
        error: `技能来源不存在：${requestedRoot == null || requestedRoot === "" ? "(空)" : requestedRoot}`,
      };
    }
    return readonlyError("create");
  }
  const root = definition.path;
  const requestedName = String((input && input.name) || "").trim();
  const name = toKebab(requestedName);
  const description = String((input && input.description) || "").trim();
  const body = String((input && input.body) || "").trim();
  const form = String((input && input.form) || "bundle") === "flat" ? "flat" : "bundle";
  if (!name || !KEBAB_RE.test(name) || entryPath(root, name) === null)
    return {
      ok: false,
      error: `无法生成合法 kebab-case 名称（原始名: ${requestedName}）`,
      code: "error.import.invalidName",
      params: { name: requestedName },
    };
  if (!description)
    return {
      ok: false,
      error: "技能简介不能为空",
      code: "error.create.descriptionRequired",
    };
  if (!body)
    return {
      ok: false,
      error: "技能正文不能为空",
      code: "error.create.bodyRequired",
    };
  if (description.length > 500 || body.length > 1 << 18)
    return { ok: false, error: "技能内容过长", code: "error.create.tooLarge" };
  // 附件的闸一律复用导入那条链（normalizeUploadPath + writeUploadedEntries 里的 32 MiB /
  // 64 MiB / 1000 条），不另立规矩：界面上新建的技能与导入的技能带同一份 `references/`
  // 时，落盘形态必须一致。SKILL.md 是本次要写的正文，不能被附件占用。
  const files: unknown[] = Array.isArray(input && input.files) ? (input.files as unknown[]) : [];
  try {
    for (const item of files) {
      const rel = normalizeUploadPath((item as { path?: unknown })?.path).path;
      if (/(^|\/)skill\.md$/i.test(rel))
        return {
          ok: false,
          error: `附件不能占用 SKILL.md（正文由本次创建写入）: ${rel}`,
          code: "error.create.reservedPath",
          params: { path: rel },
        };
    }
  } catch (error) {
    return uploadError(error);
  }
  if (files.length && form === "flat")
    return {
      ok: false,
      error: "单文件技能不能带附件：附件需要目录形态",
      code: "error.create.filesWithFlat",
    };
  if (
    await safeExistingEntryPaths(root, name).then((items) => items.length > 0)
  )
    return {
      ok: false,
      error: `同名技能已存在: ${name}`,
      code: "error.create.conflict",
      params: { name },
    };
  await fs.mkdir(root, { recursive: true });
  const content = `---\nname: ${name}\ndescription: ${yamlString(description)}\n---\n\n${body}\n`;
  if (form === "flat") {
    // flat 形态：直接写 <root>/<name>.md（规则/单文件技能用；bundle 见下方目录分支）
    const flatPath = resolve(root, `${name}.md`);
    await writeFileAtomically(flatPath, content);
    if (log) log("create", `创建 ${flatPath}`);
    return { name, path: flatPath, root: definition.key };
  }
  // 上方 entryPath(root, name) === null 的守卫已保证目标非空，断言只为让类型收敛。
  const target = entryPath(root, name) as string;
  const stage = temporaryPath(target, "create");
  try {
    await fs.mkdir(stage);
    await fs.writeFile(join(stage, "SKILL.md"), content, "utf8");
    // 附件写进**同一个临时目录**再整体改名到位：中途失败时目标路径根本不存在，
    // 不会留下「有 SKILL.md 没有 references」的半截技能（下方 catch 顺手把 stage 清掉）。
    if (files.length) await writeUploadedEntries(stage, files);
    await renameWithRetry(stage, target);
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    // 带附件时把失败收拢成结果对象：路径非法 / 超限这些都是用户输入问题，抛出去只会
    // 让界面拿到一句英文堆栈。不带附件时照旧抛（与改动前一字不差）。
    if (files.length) return uploadError(error);
    throw error;
  }
  if (log) log("create", `创建 ${join(target, "SKILL.md")}`);
  return { name, path: join(target, "SKILL.md"), root: definition.key };
}

/** 更新技能入参。与 `CreateSkillInput` 的差别就在"可选"：省略 = 保持原样。 */
interface UpdateSkillInput {
  name: unknown;
  description?: unknown;
  body?: unknown;
}

/**
 * 改写一份**已存在**的技能（bundle 的 `SKILL.md` 或 flat 的 `<name>.md`）。
 *
 * 为什么是独立函数、而不是给 `createSkill` 加一个 `allowOverwriteInOwnRoot` 开关：
 * 「静默覆盖」这件事不该出现在同一个入口的签名里 —— 调用方读到的函数名必须已经说明了
 * 它是破坏性的，否则一次参数写错就从"新建"变成"覆盖别人的技能"。
 *
 * 写入复用同一套原子写（stage 文件 + `renameWithRetry`）。bundle 形态**只换 SKILL.md**，
 * 目录里其余文件（附件、脚本、参考文档）原样留着 —— 整目录替换会把它们全删掉。
 *
 * 边界：只在 `options.root`（默认 hub = `$DSH_HOME/tool-management/skills`）**里面已经
 * 存在**的那一份上写。文件不在那里就是"不存在"，**绝不新建**（新建是 `createSkill` 的事，
 * 它的冲突检查会拒掉同名）。
 *
 * 「胜出者必须是 hub 这一份」这层判定不在这里：它要读来源排序与首选设置，属于状态层
 * （见 service.ts 的 `skill-update` op）。本函数只保证"不越出给定根"。
 */
export async function updateSkill(
  input: UpdateSkillInput,
  log: LogFn | undefined,
  options: CreateSkillOptions = {},
): Promise<CreateSkillResult | FailureResult> {
  const requestedRoot = Object.prototype.hasOwnProperty.call(options, "root")
    ? options.root
    : rootByKey("hub") || rootByKey("dsh");
  const definition = await checkedWritableRootDefinition(requestedRoot);
  if (definition && definition.ok === false) return definition;
  if (!definition) {
    if (!rootDefinition(requestedRoot)) {
      return {
        ok: false,
        code: "error.root.unknown",
        params: { root: String(requestedRoot == null ? "" : requestedRoot) },
        error: `技能来源不存在：${requestedRoot == null || requestedRoot === "" ? "(空)" : requestedRoot}`,
      };
    }
    return readonlyError("update");
  }
  const root = definition.path;
  const requestedName = String((input && input.name) || "").trim();
  const name = toKebab(requestedName);
  if (!name || !KEBAB_RE.test(name) || entryPath(root, name) === null)
    return {
      ok: false,
      error: `无法生成合法 kebab-case 名称（原始名: ${requestedName}）`,
      code: "error.import.invalidName",
      params: { name: requestedName },
    };
  // 形态判定与 `resolveEntry` 同口径：bundle 目录优先，其次 flat 单文件。
  const bundleDir = entryPath(root, name) as string;
  const bundleDoc = join(bundleDir, "SKILL.md");
  const flatDoc = resolve(root, `${name}.md`);
  const exists = async (p: string): Promise<boolean> =>
    await fs.stat(p).then(() => true).catch(() => false);
  const existingDoc = (await exists(bundleDoc)) ? bundleDoc : (await exists(flatDoc)) ? flatDoc : null;
  if (!existingDoc)
    return {
      ok: false,
      code: "error.update.notFound",
      error: `技能不存在（本插件落点里没有 ${name}）：本工具只改本插件自己写的技能，不新建、也不动官方根里的`,
      params: { name },
    };
  const current = parseSkillDoc(await fs.readFile(existingDoc, "utf8"));
  const curDescription = unquote(String(current.map.description ?? "")).trim();
  const curBody = String(current.body ?? "").trim();
  // 省略 = 保持。注意区分"未给"与"给了空串"：空串是显式意图，会被下面的必填校验挡下并
  // 说明缺哪个 —— 静默保留会让模型以为清掉了。
  const description = input && input.description !== undefined
    ? String(input.description).trim()
    : curDescription;
  const body = input && input.body !== undefined ? String(input.body).trim() : curBody;
  if (!description)
    return { ok: false, error: "技能简介不能为空", code: "error.create.descriptionRequired" };
  if (!body)
    return { ok: false, error: "技能正文不能为空", code: "error.create.bodyRequired" };
  if (description.length > 500 || body.length > 1 << 18)
    return { ok: false, error: "技能内容过长", code: "error.create.tooLarge" };
  const content = `---\nname: ${name}\ndescription: ${yamlString(description)}\n---\n\n${body}\n`;
  if (existingDoc === flatDoc) {
    await writeFileAtomically(flatDoc, content);
    if (log) log("update", `更新 ${flatDoc}`);
    return { name, path: flatDoc, root: definition.key };
  }
  const stage = temporaryPath(existingDoc, "update");
  try {
    await fs.writeFile(stage, content, "utf8");
    await renameWithRetry(stage, existingDoc);
  } catch (error) {
    await fs.rm(stage, { force: true }).catch(() => undefined);
    throw error;
  }
  if (log) log("update", `更新 ${existingDoc}`);
  return { name, path: existingDoc, root: definition.key };
}

/** 详情弹窗列出的 bundle 附件上限：再多就不是给人看的清单了。 */
const MAX_DETAIL_ATTACHMENTS = 200;
const MAX_DETAIL_ATTACHMENT_DEPTH = 6;

/**
 * 列出 bundle 目录里除顶层 `SKILL.md` 之外的普通文件（相对路径 + 字节数）。
 *
 * 走 lstat 并跳过符号链：这份清单会原样列进详情弹窗、也会打印给模型看，
 * 里面混一条指向目录树之外的链就是误导。深度与条数都有上限，超了如实标 truncated。
 */
async function listBundleAttachments(dir: string): Promise<{
  files: Array<{ path: string; size: number }>;
  truncated: boolean;
}> {
  const files: Array<{ path: string; size: number }> = [];
  let truncated = false;
  async function walk(base: string, prefix: string, depth: number): Promise<void> {
    let items;
    try {
      items = await fs.readdir(base, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (depth === 0 && item.name.toLowerCase() === "skill.md") continue;
      const abs = join(base, item.name);
      let stat;
      try {
        stat = await fs.lstat(abs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (depth + 1 >= MAX_DETAIL_ATTACHMENT_DEPTH) continue;
        await walk(abs, rel, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (files.length >= MAX_DETAIL_ATTACHMENTS) {
        truncated = true;
        return;
      }
      files.push({ path: rel, size: stat.size });
    }
  }
  await walk(dir, "", 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated };
}

/**
 * 一条技能的详情：正文、元数据与随包附件清单。
 *
 * @param keyOrRoot 来源 key，或已解析好的来源定义（自定义来源由 service 层解析后传入）
 * @param name 技能名（frontmatter 里的声明名，不是文件夹名）
 * @param options.projectCwds 项目来源要在这些工作区里解析
 * @returns 成功时带正文与附件清单；来源未知 / 技能不存在 / 不可加载时返回带 `code` 的失败回执
 */
export async function skillDetail(
  keyOrRoot: RootInput,
  name: string,
  options: { projectCwds?: string[] } = {},
) {
  const scopedRoots = await projectRoots(options.projectCwds);
  // 支持传 key 或 definition（自定义来源由 service 层解析后传入）。
  const root =
    (keyOrRoot && typeof keyOrRoot === "object" && typeof keyOrRoot.key === "string" ? keyOrRoot : null) ||
    rootByKey(keyOrRoot) ||
    scopedRoots.find((item) => item.key === keyOrRoot);
  if (!root) {
    const unknownRoot = (keyOrRoot && typeof keyOrRoot === "object" && keyOrRoot.key) || keyOrRoot;
    return {
      ok: false,
      error: `未知技能来源: ${unknownRoot}`,
      code: "error.root.unknown",
      params: { root: unknownRoot },
    };
  }
  const entry = await visibleEntryForRoot(root, name);
  if (!entry)
    return {
      ok: false,
      error: `技能不存在: ${name}`,
      code: "error.skill.notFound",
      params: { name },
    };
  let raw;
  try {
    raw = await fs.readFile(entry.realDocPath || entry.docPath, "utf8");
  } catch {
    return {
      ok: false,
      error: `技能不存在: ${name}`,
      code: "error.skill.notFound",
      params: { name },
    };
  }
  const doc = parseSkillDoc(raw);
  const summary = entryOf(name, entry.kind, entry.docPath, doc);
  // bundle 才有附件；flat 是单文件，给 null 让调用方分清"没有目录"与"目录是空的"。
  const attachments =
    entry.kind === "bundle" ? await listBundleAttachments(dirname(entry.docPath)) : null;
  return {
    root: root.key,
    name,
    declaredName: summary.declaredName,
    description: summary.description,
    path: entry.docPath,
    kind: entry.kind,
    body: doc.body.trim(),
    frontmatter: summary.hasFrontmatter
      ? Object.fromEntries(Object.entries(doc.map))
      : null,
    diagnostics: summary.diagnostics,
    loadable: summary.loadable,
    sourceReadOnly: !root.mutable,
    attachments: attachments ? attachments.files : null,
    attachmentsTruncated: attachments ? attachments.truncated : false,
  };
}
