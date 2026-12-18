// 只读技能目录发现：允许目录链接，按发现路径过滤隐藏目录，用真实祖先路径终止循环。
import { promises as fs } from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { resolve, join, relative, sep } from "node:path";

const MAX_DEPTH = 6;
const MAX_DIRECTORIES = 2000;
const MAX_ENTRIES = 20000;
const identity = (path: string): string =>
  process.platform === "win32" ? path.toLowerCase() : path;

/** 一条只读技能条目的定位信息（不读正文）。 */
export interface ReadonlyDiscoveredEntry {
  name: string;
  kind: "bundle" | "flat";
  docPath: string;
  entryPath: string;
  realDocPath: string;
  realEntryPath: string;
  linked: boolean;
}

/** 一次只读发现的结果：根是否存在、排序后的条目、是否被预算截断。 */
export interface ReadonlyDiscoveryResult {
  exists: boolean;
  entries: ReadonlyDiscoveredEntry[];
  truncated: boolean;
}

/** 只读条目使用根下相对路径；点号表示根本身的 SKILL.md，不接受路径穿越。 */
export function validDiscoveryName(name: unknown): boolean {
  return (
    typeof name === "string" &&
    (name === "." ||
      (name.length <= 1024 &&
        name
          .split("/")
          .every(
            (part) =>
              part.length > 0 &&
              part.length <= 255 &&
              !part.startsWith(".") &&
              !/[\\:*?"<>|\0]/.test(part) &&
              !/[. ]$/.test(part) &&
              !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part),
          )))
  );
}

/** 同层目录并发处理的窗口：每个技能目录要跑 realpath + lstat，串行在 Windows 上是主要发现耗时。 */
const DISCOVERY_CONCURRENCY = 8;

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await worker(items[index] as T);
    }
  });
  await Promise.all(runners);
  return out;
}

interface DiscoveryTask {
  path: string;
  depth: number;
  ancestors: Set<string>;
}

interface DiscoveryOutcome {
  /** 该任务处理中发现的条目（只含本目录或其自身 bundle）。 */
  entries: ReadonlyDiscoveredEntry[];
  /** 该任务下次要遍历的子目录（已带上祖先链）。 */
  children: DiscoveryTask[];
}

/** 只返回文件定位信息，不读取正文，供列表、详情及策略复用同一发现与去重规则。 */
export async function discoverReadonlyEntries(root: string): Promise<ReadonlyDiscoveryResult> {
  const rootPath = resolve(root);
  let queue: DiscoveryTask[] = [
    { path: rootPath, depth: 0, ancestors: new Set<string>() },
  ];
  const byName = new Map<string, ReadonlyDiscoveredEntry>();
  let directories = 0;
  let enqueued = 1;
  let entries = 0;
  let exists = false;
  let truncated = false;
  while (queue.length > 0) {
    if (directories >= MAX_DIRECTORIES || entries >= MAX_ENTRIES) {
      truncated = true;
      break;
    }
    let wave = queue;
    queue = [];
    // 每个被处理的任务至多计一个目录；先按剩余目录预算截断，和串行预算保持同一上界。
    const remainingDirs = Math.max(0, MAX_DIRECTORIES - directories);
    if (wave.length > remainingDirs) {
      wave = wave.slice(0, remainingDirs);
      truncated = true;
    }
    const outcomes = await mapLimit(wave, DISCOVERY_CONCURRENCY, async (current): Promise<DiscoveryOutcome | null> => {
      let realDirectory: string;
      const items: Dirent[] = [];
      try {
        realDirectory = await fs.realpath(current.path);
        const key = identity(realDirectory);
        if (current.ancestors.has(key)) return null;
        // 普通 bundle 是叶子，在枚举前识别，避免资源文件耗尽整根预算。
        // 根自身的 SKILL.md 可与其他技能并存，因此根目录继续发现。
        if (current.depth > 0) {
          const docPath = join(current.path, "SKILL.md");
          let docStat: Stats | undefined;
          try {
            docStat = await fs.lstat(docPath);
          } catch (error) {
            // fs 抛出的错误按 Node 错误形状读取 code（此处只关心 ENOENT）
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          if (docStat?.isFile() && !docStat.isSymbolicLink()) {
            const name = relative(rootPath, current.path).split(sep).join("/");
            const realDocPath = await fs.realpath(docPath);
            directories++;
            return {
              entries: [{
                name,
                kind: "bundle",
                docPath,
                entryPath: current.path,
                realDocPath,
                realEntryPath: realDirectory,
                linked: identity(resolve(current.path)) !== identity(realDirectory),
              }],
              children: [],
            };
          }
        }
        const directory = await fs.opendir(current.path);
        if (current.depth === 0) exists = true;
        directories++;
        for await (const item of directory) {
          if (entries >= MAX_ENTRIES) {
            truncated = true;
            break;
          }
          entries++;
          items.push(item);
        }
      } catch {
        return null; // 失效链接或不可读目录不阻断其他来源。
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      const ancestors = new Set(current.ancestors).add(identity(realDirectory));
      const found: ReadonlyDiscoveredEntry[] = [];
      const children: DiscoveryTask[] = [];
      for (const item of items) {
        const path = join(current.path, item.name);
        const name = relative(rootPath, path).split(sep).join("/");
        if (!validDiscoveryName(name)) continue;
        try {
          // Dirent 已带类型时不再逐项 lstat；只有类型未知或符号链接才需要额外系统调用。
          let symbolic = item.isSymbolicLink();
          let isDirectory = item.isDirectory();
          let isFile = item.isFile();
          if (!symbolic && !isDirectory && !isFile) {
            const stat = await fs.lstat(path);
            symbolic = stat.isSymbolicLink();
            isDirectory = stat.isDirectory();
            isFile = stat.isFile();
          }
          if (isDirectory || symbolic) {
            if (identity(item.name) === "node_modules") continue;
            if (symbolic && !(await fs.stat(path)).isDirectory()) continue;
            if (current.depth >= MAX_DEPTH) {
              truncated = true;
              continue;
            }
            // 待遍历队列也受目录预算约束，避免宽目录占用无界内存。
            if (enqueued >= MAX_DIRECTORIES) {
              truncated = true;
              continue;
            }
            // 入口预算在结果归并阶段按队列顺序扣减，此处只记候选子目录。
            children.push({ path, depth: current.depth + 1, ancestors });
            continue;
          }
          if (!isFile) continue;
          const bundle = item.name === "SKILL.md";
          // 保留既有顶层单文件技能兼容，不把嵌套 README 或参考文档识别成技能。
          const flat =
            current.depth === 0 &&
            item.name.toLowerCase().endsWith(".md") &&
            item.name.toLowerCase() !== "skill.md";
          if (!bundle && !flat) continue;
          const entryName = bundle
            ? relative(rootPath, current.path).split(sep).join("/") || "."
            : item.name.slice(0, -3);
          if (!validDiscoveryName(entryName)) continue;
          const realDocPath = await fs.realpath(path);
          const entryPath = bundle ? current.path : path;
          const realEntryPath = bundle ? realDirectory : realDocPath;
          found.push({
            name: entryName,
            kind: bundle ? "bundle" : "flat",
            docPath: path,
            entryPath,
            realDocPath,
            realEntryPath,
            linked: identity(resolve(entryPath)) !== identity(realEntryPath),
          });
        } catch {
          /* 来源在扫描期间失效时跳过；加载前仍复验真实路径。 */
        }
      }
      return { entries: found, children };
    });
    const next: DiscoveryTask[] = [];
    for (const outcome of outcomes) {
      if (outcome === null) continue;
      for (const entry of outcome.entries) {
        // 单文件技能先到先得；bundle 与既有路径同名则覆盖（与原串行实现一致）。
        if (entry.kind === "flat" && byName.has(entry.name)) continue;
        byName.set(entry.name, entry);
      }
      for (const child of outcome.children) {
        if (enqueued >= MAX_DIRECTORIES) {
          truncated = true;
          continue;
        }
        enqueued++;
        next.push(child);
      }
    }
    queue = next;
  }
  return {
    exists,
    entries: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    truncated,
  };
}
