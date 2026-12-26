import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { safeName, usage } from './errors.js'

export const { version } = createRequire(import.meta.url)('../package.json')
export const schemaVersion = 1

const projectFlags = ['cwd', 'workspace', 'offline']
const writeFlags = ['dry-run', 'yes', 'expect', 'details']
const addFlags = ['save-dev', 'save-exact']
const commands = [
  {
    name: 'doctor', usage: 'doctor', description: 'Check the project and test fixes for peer conflicts.',
    options: [...projectFlags, 'no-fixes'], writes: false,
  },
  {
    name: 'add', usage: 'add <package...>', description: 'Resolve packages together and preview or apply the install.',
    options: [...projectFlags, ...writeFlags, ...addFlags, 'no-fixes'], writes: true,
    argument: { name: 'package', type: 'npm-spec', multiple: true, required: true },
  },
  {
    name: 'install', usage: 'install', description: 'Install the dependencies already in package.json.',
    options: [...projectFlags, ...writeFlags, 'no-fixes'], writes: true,
  },
  {
    name: 'fix', usage: 'fix [name@version]', description: 'List verified repairs or pin one exact version.',
    options: [...projectFlags, ...writeFlags], writes: true,
    argument: { name: 'name@version', type: 'exact-npm-version', multiple: false, required: false },
  },
  {
    name: 'explain', usage: 'explain <name>', description: 'Trace direct and transitive dependencies back to the project.',
    options: projectFlags, writes: false,
    argument: { name: 'name', type: 'npm-name', multiple: false, required: true },
  },
  {
    name: 'repro', usage: 'repro [package...]', description: 'Reproduce a conflict in isolation and print a small package.json.',
    options: [...projectFlags, 'save-dev'], writes: false,
    argument: { name: 'package', type: 'npm-spec', multiple: true, required: false },
  },
  {
    name: 'demo', usage: 'demo', description: 'Try a real calendar conflict in a temporary project.',
    options: ['offline'], writes: false,
  },
]
const globalFlags = ['help', 'version', 'brief', 'json', 'agent', 'human', 'no-color']
const flags = {
  help: { short: 'h', description: 'Show all commands or help for one command.' },
  version: { short: 'v', description: 'Show the Packz version.' },
  brief: { description: 'Show a short guide for coding agents.' },
  json: { description: 'Emit one JSON object. Automatic when stdout is piped.' },
  agent: { description: 'Alias for --json. Never prompt.' },
  human: { description: 'Print the terminal view, including when piped.' },
  'no-color': { description: 'Disable ANSI colors.' },
  cwd: { type: 'string', description: 'Use the project in this directory.' },
  workspace: { short: 'w', type: 'string', description: 'Target one npm workspace by package name.' },
  offline: { description: 'Use only cached npm metadata and tarballs.' },
  'dry-run': { description: 'Check the plan without applying it or prompting.' },
  yes: { short: 'y', description: 'Apply the verified plan without prompting.' },
  expect: { type: 'string', description: 'Apply only if the plan still matches this preview ID.' },
  details: { description: 'List individual changes to node_modules.' },
  'save-dev': { short: 'D', description: 'Save requested packages as development dependencies.' },
  'save-exact': { short: 'E', description: 'Pin the resolved version.' },
  'no-fixes': { description: 'Skip the search for compatible releases.' },
}

export function help(topic) {
  const selected = topic ? commands.filter(command => command.name === topic) : commands
  if (!selected.length) usage('Unknown command.')
  const names = new Set([...globalFlags, ...selected.flatMap(command => command.options)])
  const options = Array.from(names, name => ({
    name: '--' + name, type: 'boolean', required: false, ...flags[name],
  }))
  const brief = readFileSync(new URL('../agent/brief.md', import.meta.url), 'utf8').trim()
  return {
    help: 'packz <command> [options]', brief, commands: selected, options,
    examples: ['packz demo', 'packz doctor --json', 'packz add zod --dry-run', 'packz fix --dry-run'],
    exitCodes: { 0: 'success', 1: 'operation failed', 2: 'invalid input', 10: 'authentication',
      11: 'permission denied', 20: 'not found', 30: 'conflict or precondition' },
  }
}

const parserOptions = Object.fromEntries(Object.entries(flags).map(([name, { description, ...flag }]) =>
  [name, { type: 'boolean', ...flag }]))

export function parse(argv) {
  for (const input of argv) {
    if (/[\x00-\x1f\x7f]|(?:npm_|ghp_|github_pat_|sk-)[\w-]{16,}/i.test(input)) {
      usage('Remove control characters and credentials from arguments.')
    }
  }
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: parserOptions, allowPositionals: true, tokens: true })
  } catch (error) {
    if (!error.code?.startsWith('ERR_PARSE_ARGS_')) throw error
    const flag = error.message.match(/['"](-{1,2}[\w-]+)['"]/)?.[1]
    usage(flag ? `Unknown or invalid option ${flag}.` : 'Unknown option or missing option value.')
  }
  const { values, positionals, tokens } = parsed
  const seen = new Set()
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (seen.has(token.name)) usage(`Pass --${token.name} only once.`)
    seen.add(token.name)
  }
  if (values.human && (values.json || values.agent)) usage('Choose either --human or --json.')
  if (values.yes && values['dry-run']) usage('Choose either --yes or --dry-run.')
  if (values.expect !== undefined && (!values.yes || !/^[0-9a-f]{20}$/.test(values.expect))) {
    usage('Use --expect with the plan ID from a preview and --yes.')
  }
  if (values.version) return { command: 'version' }
  if (values.brief) return { command: 'brief' }

  let [name, ...args] = positionals
  if (name === 'help') {
    values.help = true
    name = args.shift()
  }
  if (name === 'i') name = 'install'
  if (name === 'install' && args.length) name = 'add'
  if (name === 'why') name = 'explain'
  if (!name || values.help) return { command: 'help', topic: name }
  const command = commands.find(item => item.name === name)
  if (!command) usage('Unknown command.')
  for (const flag of seen) {
    if (!globalFlags.includes(flag) && !command.options.includes(flag)) {
      usage(`The ${name} command does not support --${flag}.`, `Run packz ${name} --help.`)
    }
  }
  const arg = command.argument
  if ((!args.length && arg?.required) || (!arg?.multiple && args.length > Number(Boolean(arg)))) {
    usage(`Expected packz ${command.usage}.`, `Run packz ${name} --help.`)
  }
  if (args.length > 32) usage('Supply up to 32 packages per command.')
  if (name === 'fix' && !args.length && values.yes) {
    usage('Select an exact repair before using --yes.', 'Run packz fix --dry-run to see verified options.')
  }
  if (values.cwd !== undefined && (!values.cwd.trim() || /(^|[\\/])\.\.([\\/]|$)|[;&|`$]|\.(?:pem|key|env)$/i.test(values.cwd))) {
    usage('Pass a project directory with --cwd.', 'Use an absolute directory or a subdirectory of the working directory.')
  }
  if (values.workspace !== undefined && !safeName(values.workspace)) usage('Specify an npm workspace name.')
  return {
    command: name, args, cwd: values.cwd, workspace: values.workspace,
    dryRun: !!values['dry-run'], yes: !!values.yes, offline: !!values.offline,
    dev: !!values['save-dev'], exact: !!values['save-exact'] || name === 'fix',
    findFixes: !values['no-fixes'], expect: values.expect, details: !!values.details,
  }
}

export function validatePackages(input, npm) {
  const names = new Set()
  for (const raw of input.args) {
    let spec
    try {
      spec = npm.parseSpec(raw)
    } catch {
      usage('Invalid npm package specification.')
    }
    if (!safeName(spec.name) || spec.name.startsWith('-') || !['version', 'range', 'tag'].includes(spec.type)
        || raw.endsWith('@') || /[;&$`]|(?<!\|)\|(?!\|)/.test(raw)) {
      usage('Use registry package names, tags or semver ranges.', 'Examples include zod, @types/node and react@^19.')
    }
    if (input.command === 'explain' && spec.name !== raw) usage('Use a package name with no version for explain.')
    if (input.command === 'fix' && (spec.type !== 'version' || npm.semver.valid(spec.rawSpec) !== spec.rawSpec)) {
      usage('A repair requires an exact name@version.', 'Run packz fix --dry-run to see your options.')
    }
    if (names.has(spec.name)) usage(`Specify ${spec.name} only once.`)
    names.add(spec.name)
  }
  input.names = [...names]
}

// A recommendation is an argument vector. Callers can execute it without a shell.
export function invocation(input, command = input.command, args = input.args) {
  const result = ['packz', command, ...args]
  if (input.cwd) result.push('--cwd', input.cwd)
  if (input.workspace) result.push('--workspace', input.workspace)
  if (input.offline) result.push('--offline')
  if (input.details && command !== 'repro') result.push('--details')
  if (input.dev && ['add', 'repro'].includes(command)) result.push('--save-dev')
  if (input.exact && command === 'add') result.push('--save-exact')
  return result
}
