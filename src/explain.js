import { declaration } from './project.js'
import { PackzError, safeName } from './errors.js'
import { targetNode } from './resolver.js'

function dependencyPath(node, previous) {
  const result = []
  while (previous.get(node)) {
    const { edge, parent } = previous.get(node)
    result.push({
      name: safeName(edge.name) ?? '(local package)',
      version: node.version || null,
      type: edge.type,
      valid: edge.valid,
    })
    node = parent
  }
  return result.reverse()
}

export async function explain(project, name) {
  const arborist = new project.npm.Arborist(project.options)
  const source = project.info.lockfile ?? 'node_modules'
  const tree = project.info.lockfile ? await arborist.loadVirtual() : await arborist.loadActual()
  const start = targetNode(tree, project)
  const direct = declaration(project.manifest, name)
  // One shortest path per resolved copy. Traversing outbound edges also scopes
  // the search to a workspace, even for packages hoisted to the root.
  const previous = new Map([[start, null]])
  const queue = [start]
  const copies = []
  for (const parent of queue) {
    for (const edge of parent.edgesOut.values()) {
      const child = edge.to?.target
      if (!child || previous.has(child)) continue
      previous.set(child, { parent, edge })
      if (edge.name === name) {
        copies.push({
          version: child.version || null,
          dependents: child.edgesIn.size,
          path: dependencyPath(child, previous),
        })
      }
      queue.push(child)
    }
  }
  if (!direct && !copies.length) {
    throw new PackzError('PACKAGE_NOT_FOUND', `${name} is absent from ${source}.`,
      'Check the package name and selected workspace, or run packz doctor.', 20)
  }
  if (direct && !project.npm.semver.validRange(direct.range)) direct.range = '(custom source)'
  return { status: 'explained', name, source, direct, copies }
}
