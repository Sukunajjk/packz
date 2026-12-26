import { invocation } from './commands.js'
import { declaration } from './project.js'
import { problem } from './errors.js'
import { resolveTree } from './resolver.js'

function endpoints(conflict) {
  if (conflict.type !== 'peer' || !conflict.peer.found) return []
  return [conflict.dependent, { name: conflict.peer.name, version: conflict.peer.found }]
}

// Never promote a transitive package to a direct one or replace a local link.
export function eligibleChanges(project, conflict, request) {
  return endpoints(conflict).filter(({ name }) => {
    if (project.members.has(name)) return false
    if (request.names.includes(name)) return true
    const dep = declaration(project.manifest, name)
    if (!dep || (request.dev && dep.section !== 'devDependencies')) return false
    return Boolean(project.npm.semver.validRange(dep.range))
  })
}

// An equal version and peer minimum (often 1.0.0) can be a coincidence.
// Look for a second release on the same major line that tracks its peer.
function tracksPeer(metadata, { dependent, peer }, semver) {
  if (!metadata || semver.minVersion(peer.required)?.version !== dependent.version) return false
  const major = semver.major(dependent.version)
  return Object.entries(metadata.versions).some(([version, pkg]) => {
    const range = pkg.peerDependencies?.[peer.name]
    return range && version !== dependent.version && semver.valid(version) &&
      semver.major(version) === major && !semver.prerelease(version) &&
      semver.validRange(range) && semver.minVersion(range)?.version === version
  })
}

function releaseChoices(packument, target, conflict, semver, dependent) {
  const currentMajor = semver.major(target.version)
  const choices = []
  for (const [version, pkg] of Object.entries(packument.versions)) {
    if (version === target.version || !semver.valid(version) || semver.prerelease(version) || pkg.deprecated) continue
    // Ancient releases often have very broad peer ranges. Avoid recommending
    // a multi-major rollback just because the resolver accepts it.
    if (semver.major(version) < currentMajor - 1) continue
    if (pkg.engines?.node && !semver.satisfies(process.version, pkg.engines.node)) continue
    if (target.name === conflict.peer.name) {
      if (!semver.satisfies(version, conflict.peer.required)) continue
    } else {
      const required = pkg.peerDependencies?.[conflict.peer.name]
      if (required && !semver.satisfies(conflict.peer.found, required)) continue
      // A very old version with no peer metadata is rarely a useful repair.
      if (!required && semver.lt(version, target.version)) continue
    }
    choices.push(version)
  }
  const distance = value => Math.abs(semver.major(value) - currentMajor)
  choices.sort((a, b) => distance(a) - distance(b) || semver.rcompare(a, b))
  // Packages released in lockstep often use their own release as the minimum
  // peer version. Prefer that matching pair within the nearest major line.
  const paired = conflict.dependent.version
  if (target.name === conflict.peer.name && choices.includes(paired) &&
      distance(paired) === distance(choices[0]) && tracksPeer(dependent, conflict, semver)) {
    choices.splice(choices.indexOf(paired), 1)
    choices.unshift(paired)
  }
  // Sample other major lines as well as the closest one if there are many patches.
  const majors = new Map()
  for (const version of choices) {
    const major = semver.major(version)
    if (!majors.has(major)) majors.set(major, version)
  }
  return [...new Set([choices[0], choices[1], ...majors.values(), ...choices].filter(Boolean))].slice(0, 4)
}

function candidateCommand(request, name, version) {
  const spec = `${name}@${version}`
  const args = [...request.args]
  const index = request.names.indexOf(name)
  if (index < 0) args.push(spec)
  else args[index] = spec
  return { ...request, args, exact: true, command: request.args.length ? 'add' : 'fix' }
}

async function findOne(project, request, target, choices, baseline, warnings) {
  const { semver } = project.npm
  const { name, version: from } = target
  const previous = request.names.includes(name) && baseline?.edgesOut.get(name)?.to?.version
  for (const to of choices) {
    if (previous && semver.valid(previous) && semver.compare(to, previous) !== semver.compare(from, previous)) continue
    const candidate = candidateCommand(request, name, to)
    try {
      const result = await resolveTree(project, candidate)
      if (result.conflict || result.target.edgesOut.get(name)?.to?.version !== to) continue
      return {
        name, from, to, major: semver.major(from) !== semver.major(to),
        direction: semver.gt(to, from) ? 'upgrade' : 'downgrade',
        verified: true, argv: invocation(candidate),
      }
    } catch (error) {
      if (['ETARGET', 'E404', 'EBADENGINE', 'EBADPLATFORM', 'EOVERRIDE'].includes(error.code)) continue
      if (error.code === 'ENOTCACHED') {
        warnings.add('The npm cache is incomplete. More repairs may be available online.')
        continue
      }
      throw error
    }
  }
}

export async function findFixes(project, conflict, request, baseline) {
  const warnings = new Set()
  const targets = eligibleChanges(project, conflict, request)
  const metadata = await Promise.allSettled(targets.map(target =>
    project.npm.pacote.packument(target.name, project.options)))
  const dependent = metadata.find(item => item.value?.name === conflict.dependent.name)?.value
  const results = await Promise.allSettled(targets.map(async (target, index) => {
    const item = metadata[index]
    if (item.status === 'rejected') throw item.reason
    const choices = releaseChoices(item.value, target, conflict, project.npm.semver, dependent)
    return findOne(project, request, target, choices, baseline, warnings)
  }))
  const fixes = []
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') {
      const { code, suggestion } = problem(result.reason)
      warnings.add(`Could not check ${targets[index].name} (${code}). ${suggestion}`)
    } else if (result.value) {
      fixes.push(result.value)
    }
  }
  fixes.sort((a, b) => Number(a.major) - Number(b.major) ||
    Number(a.direction === 'downgrade') - Number(b.direction === 'downgrade'))
  return { fixes, warnings: [...warnings] }
}
