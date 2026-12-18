// 架构依赖方向与客户端分片边界检查（源码层，构建前即可跑）。
//
// 规则写在 docs/MODULES.md：
//   1. 只有 src/index.ts 是装配根，其他模块不得反向 import 它；
//   2. compat/ 是宿主兼容底座，不得依赖 ops/ runtime/ tools/ 或各业务域；
//   3. runtime/ 与 ops/ 不得依赖客户端；tools/ 不得直接依赖 ops/；
//   4. 客户端分片共享单个 factory 作用域，不得写 import/export，不得 require 相对路径，
//      require 只能落在宿主 ModuleLoader 提供的包名单内。
//
// 为什么要这层门禁：拆分解耦后，一个「顺手反向 import」既不报类型错，也可能在运行时
// 触发 ESM 初始化顺序问题；客户端分片的相对 require 则会在宿主加载器里直接缺失。
import ts from 'typescript'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const srcDir = join(root, 'src')
const clientDir = join(srcDir, 'client')

const ALLOWED_CLIENT_REQUIRES = new Set(['react', 'react-dom', 'react-dom/client'])
const violations = []

const posix = (p) => p.split('\\').join('/')
const relOf = (abs) => posix(relative(root, abs))

function walkTs(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'client') continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) walkTs(abs, out)
    else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) out.push(abs)
  }
  return out
}

function resolveLocal(fromAbs, spec) {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromAbs), spec)
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base + '.ts',
    base + '.tsx',
    join(base, 'index.ts'),
  ]
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return relOf(candidate)
    } catch { /* 不是文件就试下一个 */ }
  }
  return null
}

function checkTs(file) {
  const rel = relOf(file)
  const source = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const specs = []
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) {
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) specs.push(stmt.moduleSpecifier.text)
    } else if (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)) {
      const expr = stmt.moduleReference.expression
      if (expr && ts.isStringLiteral(expr)) specs.push(expr.text)
    }
  }
  for (const spec of specs) {
    const target = resolveLocal(file, spec)
    if (target === null) continue
    if (rel !== 'src/index.ts' && target === 'src/index.ts') {
      violations.push(`${rel}: 非装配根模块不得 import src/index.ts`)
      continue
    }
    if (rel.startsWith('src/compat/')) {
      const forbidden = ['src/ops/', 'src/runtime/', 'src/tools/', 'src/mcp/', 'src/memories/', 'src/evolution/', 'src/client/']
      if (forbidden.some((prefix) => target.startsWith(prefix)) || target === 'src/index.ts') {
        violations.push(`${rel}: compat 底座不得依赖 ${target}`)
      }
    }
    if ((rel.startsWith('src/runtime/') || rel.startsWith('src/ops/')) && target.startsWith('src/client/')) {
      violations.push(`${rel}: 后端不得依赖客户端 ${target}`)
    }
    if (rel.startsWith('src/tools/') && target.startsWith('src/ops/')) {
      violations.push(`${rel}: tools 不得直接依赖 ops（${target}）`)
    }
  }
}

function checkClientSlice(file) {
  const rel = relOf(file)
  const source = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isExportAssignment(node)) {
      violations.push(`${rel}: 客户端分片不得写 import/export（分片共享同一个 factory 作用域）`)
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (ts.isIdentifier(callee) && callee.text === 'require' && node.arguments.length >= 1) {
        const arg = node.arguments[0]
        if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
          const spec = arg.text
          if (spec.startsWith('.')) violations.push(`${rel}: 客户端分片不得 require 相对路径：${spec}`)
          else if (!ALLOWED_CLIENT_REQUIRES.has(spec)) violations.push(`${rel}: 客户端分片 require 了未登记的包：${spec}`)
        }
      }
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        violations.push(`${rel}: 客户端分片不得动态 import()`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

for (const file of walkTs(srcDir)) checkTs(file)
for (const name of readdirSync(clientDir)) {
  if (name.endsWith('.js')) checkClientSlice(join(clientDir, name))
}

if (violations.length > 0) {
  console.error(`[arch] ✘ 发现 ${violations.length} 处架构违规：`)
  for (const v of violations) console.error('  - ' + v)
  process.exit(1)
}
console.log('[arch] ✔ 模块依赖方向与客户端分片边界检查通过')
