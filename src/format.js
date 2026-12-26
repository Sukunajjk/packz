import { version } from './commands.js'

function style(enabled) {
  const paint = code => value => enabled ? `\x1b[${code}m${value}\x1b[0m` : String(value)
  return { brand: paint('1;36'), bold: paint(1), dim: paint(90), good: paint(32), bad: paint(31), warn: paint(33) }
}

function commandLine(argv) {
  return argv.map(arg => /^[\w@./:+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "''")}'`).join(' ')
}

function renderHelp(result, color) {
  const single = result.commands.length === 1
  const usage = single ? `packz ${result.commands[0].usage} [options]` : result.help
  const lines = [
    `${color.brand('packz')} ${color.dim('v' + version)}  Check npm dependencies before installing.`,
    '', color.bold(usage), '',
  ]
  for (const cmd of result.commands) {
    lines.push(`  ${color.brand(cmd.usage.padEnd(21))} ${cmd.description}`)
  }
  lines.push('', color.bold('Options'))
  for (const opt of result.options) {
    const short = opt.short ? `-${opt.short}, ` : '    '
    const value = opt.type === 'string' ? ' <value>' : ''
    lines.push(`  ${(short + opt.name + value).padEnd(25)} ${opt.description}`)
  }
  if (!single) {
    lines.push('', color.bold('Try it'), ...result.examples.map(example => '  ' + example))
  }
  lines.push('', 'Pipes and agents get JSON previews. Use --yes to install. Lifecycle scripts are disabled.')
  return lines
}

function renderConflict(result, color) {
  const lines = []
  if (result.status === 'demo') lines.push(color.dim('Calendar demo · isolated project'))
  const { dependent, peer } = result.conflict
  if (result.origin === 'existing' && result.requested?.length) {
    lines.push(color.warn('This conflict already exists before adding ' + result.requested.join(', ') + '.'))
  } else if (result.origin === 'introduced') {
    lines.push('The current tree resolves. The requested install introduces this conflict.')
  }
  if (peer) {
    lines.push(
      `${color.bad('Peer conflict')}  ${color.bold(dependent.name + '@' + dependent.version)} needs ${peer.name} ${peer.required}`,
      `               Found ${color.bold(peer.name + '@' + (peer.found ?? 'unknown'))}`,
    )
  } else {
    lines.push(color.bad('npm could not resolve the dependency tree.'))
  }
  if (result.reproduction) {
    lines.push('', color.bold('Verified reproduction'), 'Save as package.json in an empty folder.', '',
      JSON.stringify(result.reproduction.manifest, null, 2), '', commandLine(result.reproduction.argv))
  } else if (result.fixes?.length) {
    lines.push('', color.bold('Verified with npm resolution'))
    for (const [index, fix] of result.fixes.entries()) {
      const tag = fix.major ? color.warn('  major version change') : ''
      lines.push(`  ${index + 1}. ${color.bold(fix.name)}  ${fix.from} → ${color.good(fix.to)}${tag}`)
      if (fix.argv) lines.push(`     ${color.brand(commandLine(fix.argv))}`)
    }
    lines.push('', color.dim('Run your application tests after changing versions.'))
  } else if (result.searched) {
    lines.push('', 'Packz could not verify a single-package repair.')
  }
  if (result.repro) lines.push(`Reproduce  ${color.brand(commandLine(result.repro))}`)
  return lines
}

function renderExplanation(result, color) {
  const lines = [`${color.bold(result.name)}  ${color.dim(result.source)}`]
  if (result.direct) lines.push(`Declared in ${result.direct.section}  ${result.direct.range}`)
  if (!result.copies.length) lines.push('Declared but missing from the saved tree.')
  for (const copy of result.copies) {
    const steps = copy.path.map(step => {
      const name = step.name + (step.version ? '@' + step.version : '')
      const tag = step.type === 'prod' ? '' : color.dim(` (${step.type})`)
      return (step.valid ? name : color.warn(name + ' [invalid]')) + tag
    })
    lines.push('  ' + ['project', ...steps].join(' → '))
  }
  return lines
}

function renderPlan(result, color) {
  const lines = []
  if (result.status === 'applied') {
    const { added, changed, removed } = result.changes
    lines.push(`${color.good('Installed')}  ${added} added, ${changed} changed, ${removed} removed`)
  } else {
    const title = result.status === 'preview' ? 'Install preview' : 'Dependencies resolve'
    lines.push(`${color.good(title)}  ${result.directCount} direct · ${result.packageCount} in tree`)
  }
  if (result.status === 'preview') {
    const { added, changed, removed } = result.changes
    lines.push(`node_modules  ${added} to add, ${changed} to change, ${removed} to remove`)
  }
  for (const pkg of result.packages) {
    const previous = pkg.previous ? pkg.previous + ' → ' : ''
    const moved = pkg.previousSection && pkg.previousSection !== pkg.section ? pkg.previousSection + ' → ' : ''
    lines.push(`  ${color.bold(pkg.name)}  ${previous}${pkg.saveAs}  ${color.dim(moved + pkg.section)}  resolved ${pkg.version}`)
  }
  if (result.operations?.length) {
    lines.push('', color.bold('Package changes'))
    for (const operation of result.operations) {
      const versions = [operation.from, operation.to].filter(Boolean).join(' → ')
      lines.push(`  ${operation.action.padEnd(7)} ${operation.name} ${versions}`)
    }
  }
  if (result.installScripts) {
    lines.push(color.warn(`Install hooks in tree: ${result.installScripts}. Packz skips lifecycle scripts.`))
  }
  if (result.apply) lines.push('', `Apply  ${color.brand(commandLine(result.apply))}`)
  return lines
}

export function format(result, enabled) {
  const color = style(enabled)
  if (result.error) return `${color.bad(result.code)}  ${result.message}\n${result.suggestion}`
  if (result.status === 'help') return renderHelp(result, color).join('\n')
  if (result.status === 'brief') return result.brief
  if (result.status === 'version') return version
  const { workspace, npmVersion, offline } = result.project
  const context = [`npm ${npmVersion}`, workspace, offline && 'offline'].filter(Boolean).join(' · ')
  const lines = [`${color.brand('packz')}  ${color.dim(context)}`, '']
  if (result.conflict) lines.push(...renderConflict(result, color))
  else if (result.status === 'explained') lines.push(...renderExplanation(result, color))
  else lines.push(...renderPlan(result, color))
  for (const warning of result.warnings ?? []) lines.push(color.warn(warning))
  return lines.join('\n')
}
