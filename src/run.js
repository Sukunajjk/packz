import { invocation, validatePackages } from './commands.js'
import { PackzError, problem } from './errors.js'
import { explain } from './explain.js'
import { eligibleChanges, findFixes } from './fixes.js'
import { loadNpm } from './npm.js'
import { openProject } from './project.js'
import { demoManifest, reproduce, withFixture } from './repro.js'
import { describeTree, resolveTree, sameConflict } from './resolver.js'
import { installPlan } from './plan.js'

function baseRequest(input) {
  return { ...input, args: [], names: [], dev: false, exact: false }
}

async function diagnose(project, input, conflict) {
  let origin = 'existing'
  let request = input
  let baseline
  const warnings = []
  if (input.args.length) {
    origin = 'unknown'
    try {
      const current = await resolveTree(project)
      if (!current.conflict) {
        origin = 'introduced'
        baseline = current.target
      } else if (sameConflict(current.conflict, conflict)) {
        origin = 'existing'
        request = baseRequest(input)
      } else {
        warnings.push('The project also has a different conflict. Run packz doctor first.')
      }
    } catch (error) {
      const cause = problem(error)
      warnings.push(`Could not check the baseline (${cause.code}). ${cause.suggestion}`)
    }
  }

  const details = { conflict, origin, requested: input.args }
  if (input.command === 'repro') {
    const reproduction = await reproduce(project, conflict)
    if (reproduction) return { status: 'reproduced', ...details, reproduction, warnings }
    warnings.push('The same error could not be verified with two isolated registry packages.')
    return { status: 'conflict', ...details, reproduction: null, warnings, fixes: [] }
  }
  const repairs = input.findFixes ? await findFixes(project, conflict, request, baseline) : { fixes: [], warnings: [] }
  return {
    status: 'conflict', ...details,
    fixes: repairs.fixes, searched: input.findFixes,
    repro: invocation(request, 'repro'), warnings: [...warnings, ...repairs.warnings],
  }
}

async function prepare(project, input) {
  if (input.command === 'explain') return { report: await explain(project, input.args[0]) }

  const fixing = input.command === 'fix' && input.args.length === 1
  if (fixing) {
    const current = await resolveTree(project)
    const candidates = current.conflict ? eligibleChanges(project, current.conflict, baseRequest(input)) : []
    const selected = project.npm.parseSpec(input.args[0])
    if (!candidates.some(pkg => pkg.name === selected.name && pkg.version !== selected.rawSpec)) {
      throw new PackzError('STALE_FIX', 'That version change does not target a current peer conflict.',
        'Run packz fix --dry-run again. Use packz add for ordinary version changes.', 30)
    }
  }

  const result = await resolveTree(project, input)
  if (result.conflict) {
    if (fixing) {
      throw new PackzError('FIX_REJECTED', 'The proposed repair still leaves a dependency conflict.',
        'Run packz fix --dry-run to check other versions.', 30)
    }
    return { report: await diagnose(project, input, result.conflict) }
  }

  const details = describeTree(project, result, input)
  if (!['install', 'add'].includes(input.command) && !fixing) {
    return { report: { status: 'healthy', ...details } }
  }
  return installPlan(project, result, input, details)
}

export async function run(input) {
  const npm = loadNpm()
  validatePackages(input, npm)
  if (input.command === 'demo') {
    return withFixture(demoManifest, async cwd => {
      const project = await openProject({ cwd, offline: input.offline }, npm)
      const { report } = await prepare(project, { ...input, command: 'doctor' })
      // Example fixes must never produce a runnable write in the caller's project.
      return {
        project: project.info,
        report: {
          status: 'demo', manifest: demoManifest, conflict: report.conflict,
          fixes: report.fixes?.map(({ argv, ...fix }) => fix) ?? [], warnings: report.warnings,
        },
      }
    })
  }

  const project = await openProject(input, npm)
  const plan = await prepare(project, input)
  return { project: project.info, ...plan }
}
