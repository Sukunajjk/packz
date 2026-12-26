import { relative, sep } from 'node:path'
import { declaration } from './project.js'
import { PackzError, safeName } from './errors.js'

function peerConflict(edge, found, semver) {
  if (!edge?.type?.startsWith('peer') || !safeName(edge.from?.name) || !safeName(edge.name) ||
      !semver.valid(edge.from.version) || !semver.validRange(edge.spec)) {
    return { type: 'resolution' }
  }
  return {
    type: 'peer',
    dependent: { name: edge.from.name, version: edge.from.version },
    peer: {
      name: edge.name, required: edge.spec, found: semver.valid(found),
      optional: edge.type === 'peerOptional',
    },
  }
}

export function sameConflict(left, right) {
  return left?.type === 'peer' && right?.type === 'peer' &&
    left.dependent.name === right.dependent.name &&
    left.dependent.version === right.dependent.version &&
    left.peer.name === right.peer.name && left.peer.found === right.peer.found &&
    left.peer.required === right.peer.required
}

export function targetNode(tree, project) {
  if (!project.info.workspace) return tree.target
  const location = relative(project.root, project.target).split(sep).join('/')
  const node = tree.inventory.get(location)
  if (!node) {
    throw new PackzError('WORKSPACE_UNRESOLVED', 'The workspace is missing from npm’s dependency graph.',
      'Check the workspace name and root lockfile.', 30)
  }
  return node.target
}

// A lockfile created with --legacy-peer-deps can leave an invalid peer in an
// otherwise resolved tree. Check it before calling a candidate a verified fix.
function invalidPeer(tree, semver) {
  for (const node of tree.inventory.values()) {
    if (node.isLink || node.extraneous || node.inert) continue
    for (const edge of node.edgesOut.values()) {
      if (edge.peer && !edge.valid && (edge.to || !edge.optional)) {
        return peerConflict(edge, edge.to?.version, semver)
      }
    }
  }
}

export async function resolveTree(project, { args = [], dev = false, exact = false } = {}) {
  const { npm, options } = project
  const settings = {
    ...options,
    add: args, saveType: dev ? 'dev' : null,
    savePrefix: exact ? '' : options.savePrefix ?? '^',
  }
  const arborist = new npm.Arborist(settings)
  let tree
  try {
    tree = await arborist.buildIdealTree(settings)
  } catch (error) {
    if (error.code !== 'ERESOLVE') throw error
    const current = [error.current, error.peerConflict?.current]
      .find(node => node && node.name === error.edge?.name)
    return { conflict: peerConflict(error.edge, current?.version, npm.semver) }
  }
  const conflict = invalidPeer(tree, npm.semver)
  if (conflict) return { conflict }
  return { tree, target: targetNode(tree, project), arborist, settings }
}

function rangeForDisplay(range, semver) {
  if (!range) return null
  return semver.validRange(range) || /^[\w-]+$/.test(range) ? range : '(custom source)'
}

export function describeTree(project, resolution, input) {
  const { tree, target, settings } = resolution
  const { semver, parseSpec } = project.npm
  const packages = []
  const warnings = []
  let packageCount = 0
  let installScripts = 0
  for (const node of tree.inventory.values()) {
    if (node.isRoot || node.isLink || node.inert || node.extraneous || node.isWorkspace) continue
    packageCount++
    if (node.package.hasInstallScript || node.package.scripts?.install || node.package.scripts?.postinstall ||
        node.package.scripts?.preinstall) installScripts++
  }
  for (const raw of input.args) {
    const spec = parseSpec(raw)
    const edge = target.edgesOut.get(spec.name)
    if (!edge?.to || !edge.valid) {
      throw new PackzError('MISSING_TARGET', 'The requested package is absent from the resolved tree.',
        'Check optional dependencies and platform constraints.', 30)
    }
    const node = edge.to.target
    const old = declaration(project.manifest, spec.name)
    const prefix = settings.savePrefix + node.version
    const keepRange = spec.type === 'range' && spec.rawSpec !== '*' &&
      !semver.subset(prefix, spec.rawSpec, { loose: true })
    const section = declaration(target.package, spec.name)?.section ?? 'dependencies'
    packages.push({
      name: spec.name, version: node.version, section,
      previous: rangeForDisplay(old?.range, semver), previousSection: old?.section ?? null,
      saveAs: keepRange ? spec.rawSpec : prefix,
    })
    if (node.package.deprecated) warnings.push(`${spec.name}@${node.version} is deprecated.`)
    const engines = node.package.engines?.node
    if (engines && semver.validRange(engines) && !semver.satisfies(process.version, engines)) {
      warnings.push(`${spec.name}@${node.version} requires Node ${engines}. Running ${process.version}.`)
    }
  }
  return { packageCount, directCount: target.edgesOut.size, packages, installScripts, warnings }
}
