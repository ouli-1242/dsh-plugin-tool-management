// 技能 provider 候选：按 cwd 分桶的 TTL / 在飞合流 / 失效代数缓存，以及候选正文取回。
import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import { pathIdentity } from "./core-util.js";
import type { ProviderCandidate, ScanResult, SkillSource } from "./core-types.js";
import { resolveEntry } from "./entry-lookup.js";
import { parseSkillDoc } from "./frontmatter.js";
import { CUSTOM_ROOT_KEY_RE, PROJECT_ROOT_KEY_RE, customRootsFromState, effectiveSkillPolicy, entryOf, groupLoadableSkillsByName, readManagerState, scanDeduplicatedRoots } from "./manager-state.js";
import { OFFICIAL_SOURCE_KEY, officeKitApplies, officialOfficeRuntimeSection } from "./official.js";
import { activeUserRoots, projectRoots, rootByKey } from "./skill-roots.js";

const USER_DSH_POLICY_RANK = 399;

/**
 * provider 候选缓存：按 cwd 分桶，TTL + 同键在飞合流 + 失效代数。
 *
 * 宿主会在每次目录刷新 / 多个查看方查询时调 `list()`；每次全量扫描来源并读正文
 * （自定义只读目录实测约 30ms）太贵。失效由 `invalidateSkills()` 主动触发：watcher
 * 发现文件变化、插件写操作成功、会话层技能启停变化都会调它。
 */
const PROVIDER_CACHE_TTL_MS = 2000;
const PROVIDER_CACHE_MAX = 24;
const providerCandidateCache = new Map<string, { at: number; value: ProviderCandidate[] }>();
const providerCandidateInflight = new Map<string, { gen: number; promise: Promise<ProviderCandidate[]> }>();
let providerCandidateGeneration = 0;

/**
 * 清空 provider 候选缓存并换代：在飞的扫描结果不会在失效后回填。
 *
 * @remarks 由 skills 服务的 `invalidateSkills()` 调用；宿主 provider 的 `control.invalidate()`
 * 会另行清掉宿主自己的目录缓存。
 */
export function invalidateProviderCandidates(): void {
  providerCandidateGeneration += 1;
  providerCandidateCache.clear();
  providerCandidateInflight.clear();
}

async function computeProviderCandidates(
  options: { cwd?: string } = {},
): Promise<ProviderCandidate[]> {
  const policyResult = await readManagerState();
  const candidates: ProviderCandidate[] = [];
  const user = activeUserRoots(policyResult.state).concat(
    customRootsFromState(policyResult.state).filter(
      (root) => !policyResult.state.removedSources.includes(root.key),
    ),
  );
  const userScans = await scanDeduplicatedRoots(user);
  const items = user.flatMap((root) =>
    (userScans.get(root.key) as ScanResult).entries.map((entry) => ({
      root,
      entry,
    })),
  );
  const cwd =
    options && typeof options.cwd === "string" ? options.cwd : undefined;
  if (cwd) {
    const roots = await projectRoots([cwd]);
    for (const root of roots) {
      const scanned = (await scanDeduplicatedRoots([root])).get(
        root.key,
      ) as ScanResult;
      for (const entry of scanned.entries) items.push({ root, entry });
    }
  }
  // 与管理页 markWinners 同一个 preferred 表、同一个分组函数 —— 界面与模型必须挑同一个赢家。
  const preferredSkills = policyResult.state.preferredSkills || null;
  for (const group of groupLoadableSkillsByName(items, preferredSkills).values()) {
    const winner = group[0];
    if (winner === undefined) continue;
    const { root, entry } = winner;
    const project = root.scope === "project";
    const policyOnly = root.mutable;
    const policy = effectiveSkillPolicy(policyResult, root, entry);
    // 近作用域先于 rank 决胜；冲突时必须提供真正的赢家，避免预设原生副本回流。
    // 禁用状态不参与选赢家，禁用赢家仍需阻断低优先级副本。
    const needsOverlay =
      !policyOnly ||
      group.length > 1 ||
      policy.override !== undefined ||
      !entry.invocationPolicyValid ||
      policyResult.writable === false;
    if (!needsOverlay) continue;
    candidates.push({
      name: entry.declaredName,
      description: entry.description,
      invocation: {
        modelInvocable: policy.modelInvocable,
        userInvocable: policy.userInvocable,
      },
      provider: "dsh-plugin-tool-management-external",
      source: project
        ? (root.kind as string)
        : root.key === "official"
          ? "bundled"
          : root.key === "dsh"
          ? "user-dsh"
          : CUSTOM_ROOT_KEY_RE.test(root.key)
            ? "custom"
            : `agent-${root.key}`,
      rank: project
        ? root.rank - 1
        : root.key === "dsh"
          ? USER_DSH_POLICY_RANK
          : (entry.providerRank ?? root.rank),
      locator: {
        rootKey: root.key,
        entryName: entry.name,
        path: entry.docPath,
        realEntryPath: entry.realEntryPath,
        realDocPath: entry.realDocPath,
      },
      resourceBase: {
        kind: "directory",
        path: entry.kind === "bundle" ? entry.realEntryPath : root.path,
      },
      path: entry.docPath,
      metadata: {
        dshSkillsManager: {
          root: root.key,
          readOnly: !root.mutable,
          sourceReadOnly: !root.mutable,
          policyOnly,
        },
      },
    });
  }
  return candidates;
}

/**
 * 生成 manager provider 候选：保留禁用候选以阻止低优先级重名副本意外激活。
 *
 * **同名首选必须传进分组**。此前这里调
 * `groupLoadableSkillsByName(items)` 时没带 `preferred`，而管理页（`markWinners`）带了 ——
 * 于是「同名首选」只在界面上生效：用户把 A 设为首选，界面把 A 标成「同名首选」、把 B 标成
 * 「被覆盖」，模型侧却仍按 rank 拿到 B。**界面说的和模型用的不是同一份**，且没有任何一处报错。
 *
 * 分组函数本身是共用的（同一份排序规则），缺的只是这个参数；传进去两侧即同源。
 * 未命中（键已失效 / 来源被移除）时分组函数自己退化为纯 rank 顺序，与界面一致。
 */
export async function listProviderCandidates(
  options: { cwd?: string } = {},
): Promise<ProviderCandidate[]> {
  const key = options && typeof options.cwd === "string" ? options.cwd : "";
  const hit = providerCandidateCache.get(key);
  if (hit !== undefined && Date.now() - hit.at < PROVIDER_CACHE_TTL_MS) {
    return hit.value.slice();
  }
  const running = providerCandidateInflight.get(key);
  if (running !== undefined && running.gen === providerCandidateGeneration) {
    return (await running.promise).slice();
  }
  const gen = providerCandidateGeneration;
  let promise: Promise<ProviderCandidate[]>;
  promise = computeProviderCandidates(options).then((value) => {
    // 扫描期间发生过失效 → 这份结果可能是旧快照，不落缓存。
    if (gen === providerCandidateGeneration) {
      providerCandidateCache.set(key, { at: Date.now(), value });
      while (providerCandidateCache.size > PROVIDER_CACHE_MAX) {
        const oldest = providerCandidateCache.keys().next();
        if (oldest.done === true) break;
        providerCandidateCache.delete(oldest.value);
      }
    }
    return value;
  }).finally(() => {
    const current = providerCandidateInflight.get(key);
    if (current !== undefined && current.promise === promise) providerCandidateInflight.delete(key);
  });
  providerCandidateInflight.set(key, { gen, promise });
  return (await promise).slice();
}

/**
 * 按候选取回技能正文 —— 宿主 provider 的 `get()` 走这里。
 *
 * 候选里的 locator 是**上一次扫描时的快照**，取回时必须逐项复核（来源、声明名、真实路径、
 * 文档真实路径）：任何一项对不上就返回 `undefined`，让宿主回落到别的 provider。返回 `undefined`
 * 与返回空正文是两件事 —— 前者表示「这条我不认」，后者会被模型当成一份空技能。
 *
 * @param candidate 扫描阶段产出的候选（含 locator）
 * @param options.cwd 项目来源要在哪个工作区里重新解析
 * @returns 技能正文与元数据；候选失效、路径对不上或读取失败时为 `undefined`
 */
export async function getProviderSkill(
  candidate: ProviderCandidate | null | undefined,
  options: { cwd?: string } = {},
) {
  const locator = candidate && candidate.locator;
  if (
    !locator ||
    typeof locator.path !== "string" ||
    typeof locator.rootKey !== "string" ||
    typeof locator.realEntryPath !== "string" ||
    typeof locator.realDocPath !== "string"
  )
    return undefined;
  let root: SkillSource | null | undefined = rootByKey(locator.rootKey);
  if (
    !root &&
    PROJECT_ROOT_KEY_RE.test(locator.rootKey) &&
    typeof options.cwd === "string"
  ) {
    root = (await projectRoots([options.cwd])).find(
      (item) => item.key === locator.rootKey,
    );
  }
  // 自定义技能目录不住在 `userRoots()` 里，它住在状态文件的 `customRoots` 里，所以
  // `rootByKey()` 恒取不到。少了这一支就是「列得出、调不动」：`state()` 扫的是
  // `userRoots() + customRootsFromState()`，官方 catalog 因此把目录里的技能列给模型，
  // 而模型真去 `skill` 工具取正文时这里返回 undefined —— 症状是
  // `skill "brainstorming" is unknown or no longer available`（用户反馈的）。
  if (
    !root &&
    CUSTOM_ROOT_KEY_RE.test(locator.rootKey)
  ) {
    root = customRootsFromState((await readManagerState()).state).find(
      (item) => item.key === locator.rootKey,
    );
  }
  if (!root) return undefined;
  try {
    const entry = await resolveEntry(root, String(locator.entryName || ""));
    if (!entry || resolve(entry.docPath) !== resolve(locator.path))
      return undefined;
    if (
      pathIdentity(entry.realEntryPath) !== pathIdentity(locator.realEntryPath)
    )
      return undefined;
    if (pathIdentity(entry.realDocPath) !== pathIdentity(locator.realDocPath))
      return undefined;
    const doc = parseSkillDoc(
      await fs.readFile(entry.realDocPath || entry.docPath, "utf8"),
    );
    const summary = entryOf(locator.entryName, entry.kind, entry.docPath, doc);
    if (!summary.loadable || summary.declaredName !== candidate.name)
      return undefined;
    // 官方 office 操作技能：补上官方 provider 在 get 时追加的 LibreOffice Kit 段
    // （SKILL.md 明文引用这段的 node/cli 路径，见上方块注释）。按正文判断而不是按技能名，
    // 官方增删 / 改名操作技能时不会漏挂。
    const officeRuntime =
      locator.rootKey === OFFICIAL_SOURCE_KEY && officeKitApplies(doc.body)
        ? officialOfficeRuntimeSection()
        : "";
    return {
      name: candidate.name,
      description: candidate.description,
      invocation: candidate.invocation,
      provider: candidate.provider,
      source: candidate.source,
      resourceBase: candidate.resourceBase,
      path: candidate.path,
      metadata: candidate.metadata,
      content: doc.body.trim() + officeRuntime,
    };
  } catch {
    return undefined;
  }
}
