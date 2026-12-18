// 技能条目定位与可见条目查找：按名称解析 bundle / flat，路径去重后定位条目。
import { promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import { isSameOrDescendant } from "../paths.js";
import { entryPath, lstatOrNull } from "./core-util.js";
import type { EntryLocation, RootInput, SkillEntry, SkillSource } from "./core-types.js";
import { CUSTOM_ROOT_KEY_RE, isInsideResolvedRoot, scanDeduplicatedRoots } from "./manager-state.js";
import { discoverReadonlyEntries, validDiscoveryName } from "./readonly-discovery.js";
import { resolvedPath, rootDefinition, userRoots } from "./skill-roots.js";

/** 按名称解析条目（bundle 优先，其次 flat）。找不到返回 null。 */
export async function resolveEntry(
  root: RootInput,
  name: string,
): Promise<EntryLocation | null> {
  const definition = rootDefinition(root);
  if (definition && !definition.mutable) {
    if (!validDiscoveryName(name)) return null;
    return (
      (await discoverReadonlyEntries(definition.path)).entries.find(
        (entry) => entry.name === name,
      ) || null
    );
  }
  // 传入 definition 对象时取它的 path；其余情况按 key 字符串处理。
  root = definition ? definition.path : (root as string);
  try {
    const bundlePath = entryPath(root, name);
    if (bundlePath === null) return null;
    const rootPath = resolve(root);
    const rootStat = await lstatOrNull(rootPath);
    if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink())
      return null;
    const rootReal = await resolvedPath(rootPath);
    const bundleStat = await lstatOrNull(bundlePath);
    if (
      bundleStat &&
      bundleStat.isDirectory() &&
      !bundleStat.isSymbolicLink()
    ) {
      const bundleDoc = join(bundlePath, "SKILL.md");
      const docStat = await lstatOrNull(bundleDoc);
      if (
        docStat &&
        docStat.isFile() &&
        !docStat.isSymbolicLink() &&
        (await isInsideResolvedRoot(rootReal, bundleDoc))
      ) {
        return {
          kind: "bundle",
          docPath: bundleDoc,
          entryPath: bundlePath,
          realDocPath: await fs.realpath(bundleDoc),
          realEntryPath: await fs.realpath(bundlePath),
          linked: false,
        };
      }
    }
    const flatDoc = resolve(rootPath, `${name}.md`);
    if (!isSameOrDescendant(rootPath, flatDoc) || rootPath === flatDoc)
      return null;
    const flatStat = await lstatOrNull(flatDoc);
    if (
      flatStat &&
      flatStat.isFile() &&
      !flatStat.isSymbolicLink() &&
      (await isInsideResolvedRoot(rootReal, flatDoc))
    ) {
      const realDocPath = await fs.realpath(flatDoc);
      return {
        kind: "flat",
        docPath: flatDoc,
        entryPath: flatDoc,
        realDocPath,
        realEntryPath: realDocPath,
        linked: false,
      };
    }
    return null;
  } catch {
    // lstat 与 realpath/readFile 之间允许来源变化，调用方统一按不存在处理。
    return null;
  }
}

/** 详情与列表共享路径去重，扫描定位信息时不读取无关技能正文。 */
export async function visibleEntryForRoot(
  root: SkillSource,
  name: string,
): Promise<SkillEntry | null> {
  if (!validDiscoveryName(name)) return null;
  // custom 来源只扫自身（不在 userRoots 里，否则根本找不到条目）。
  const roots =
    root.scope === "project" || CUSTOM_ROOT_KEY_RE.test(root.key || "")
      ? [root]
      : userRoots();
  const scans = await scanDeduplicatedRoots(roots, { metadataOnly: true });
  return (
    scans.get(root.key)?.entries.find((entry) => entry.name === name) || null
  );
}
