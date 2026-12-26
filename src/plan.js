import { createHash } from 'node:crypto'
import { invocation } from './commands.js'
import { PackzError, safeName } from './errors.js'
import { withProjectLock } from './project.js'

function summarize(diff, detailed) {
  const changes = { added: 0, changed: 0, removed: 0 }
  const operations = []
  const stack = [diff]
  while (stack.length) {
    const item = stack.pop()
    if (!item) continue
    stack.push(...item.children)
    if (!item.action) continue
    if (item.action === 'ADD') changes.added++
    if (item.action === 'CHANGE') changes.changed++
    if (item.action === 'REMOVE') changes.removed++
    if (detailed) {
      operations.push({
        action: item.action.toLowerCase(),
        name: safeName((item.ideal || item.actual).name) || '(local package)',
        from: item.actual?.version ?? null, to: item.ideal?.version ?? null,
      })
    }
  }
  if (!detailed) return { changes }
  operations.sort((a, b) => a.name.localeCompare(b.name) || a.action.localeCompare(b.action))
  return { changes, operations }
}

function planId(project, resolution, actual, packages) {
  const hash = createHash('sha256')
  const { omit, binLinks, installStrategy, workspaces } = resolution.settings
  hash.update(JSON.stringify([project.target, project.npm.version, process.version, packages,
    workspaces, omit, binLinks, installStrategy]))
  for (const [file, content] of [...project.files].sort(([a], [b]) => a.localeCompare(b))) {
    hash.update(JSON.stringify([file, content]))
  }
  // Sorting removes variation from concurrent metadata fetches. Paths, sources
  // and integrity strings contribute to the ID but stay out of the JSON report.
  for (const tree of [actual, resolution.tree]) {
    const entries = [...tree.inventory.values()].map(node =>
      [node.location, node.version, node.resolved, node.integrity, node.isLink])
    entries.sort(([a], [b]) => a.localeCompare(b))
    hash.update(JSON.stringify(entries))
  }
  return hash.digest('hex').slice(0, 20)
}

function stalePlan() {
  throw new PackzError('PLAN_CHANGED', 'The resolved install differs from the reviewed plan.',
    'Preview the change again and review the new plan ID before applying.', 30)
}

export async function installPlan(project, resolution, input, details) {
  const { arborist, settings, tree } = resolution
  const actual = await new project.npm.Arborist(project.options).loadActual({ ignoreMissing: true })
  const id = planId(project, resolution, actual, details.packages)
  if (input.expect && input.expect !== id) stalePlan()

  const workspace = project.info.workspace
  const filterNodes = workspace ? [tree.children.get(workspace), actual.children.get(workspace)].filter(Boolean) : []
  const diff = project.npm.Diff.calculate({ actual, ideal: tree, filterNodes, omit: new Set(settings.omit) })
  const apply = [...invocation(input), '--yes', '--expect', id]
  return {
    report: { status: 'preview', planId: id, ...details, ...summarize(diff, input.details), apply },
    apply: () => withProjectLock(project, async () => {
      // Reuse the reviewed ideal tree and check the installed tree again under
      // the writer lock. Arborist handles extraction, rollback and lockfiles.
      const current = await arborist.loadActual({ ignoreMissing: true })
      if (planId(project, resolution, current, details.packages) !== id) stalePlan()
      await arborist.reify(settings)
      return { status: 'applied', planId: id, ...details, ...summarize(arborist.diff, input.details) }
    }),
  }
}
