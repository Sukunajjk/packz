#!/usr/bin/env node
import { createInterface } from 'node:readline/promises'
import { help, parse, schemaVersion, version } from '../src/commands.js'
import { problem } from '../src/errors.js'
import { format } from '../src/format.js'
import { run } from '../src/run.js'

const args = process.argv.slice(2)
const machine = args.includes('--json') || args.includes('--agent') ||
  (!process.stdout.isTTY && !args.includes('--human'))
const color = process.stdout.isTTY && !args.includes('--no-color') &&
  process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb'
const interactive = !machine && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY && !process.env.CI
let command = null

function print(result, exitCode = 0) {
  const output = { schemaVersion, version, command, ok: exitCode === 0, ...result }
  const stream = result.error ? process.stderr : process.stdout
  stream.write((machine ? JSON.stringify(output) : format(output, color)) + '\n')
  process.exitCode = exitCode
}

async function ask(message) {
  const prompt = createInterface({ input: process.stdin, output: process.stderr })
  const controller = new AbortController()
  prompt.once('SIGINT', () => controller.abort())
  prompt.once('close', () => controller.abort())
  try {
    return (await prompt.question(message, { signal: controller.signal })).trim()
  } catch (error) {
    if (error.code !== 'ABORT_ERR') throw error
  } finally {
    prompt.close()
  }
  // A pending console read can keep Node alive after Ctrl+C on Windows.
  await new Promise(resolve => process.stderr.write('\nCancelled.\n', resolve))
  process.exit(130)
}

function cancel(exitCode) {
  process.stderr.write('Cancelled.\n')
  process.exitCode = exitCode
}

async function selectRepair(fixes) {
  while (true) {
    const choice = await ask('Preview a repair by number, or press Enter to cancel › ')
    if (!choice) return cancel(30)
    const selected = fixes.find((_, index) => String(index + 1) === choice)
    if (selected) return execute(parse(selected.argv.slice(1)))
    process.stderr.write('Choose a number from the list.\n')
  }
}

async function execute(input) {
  const canPrompt = interactive && !input.dryRun && !input.yes
  const { project, report, apply } = await run(input)
  const output = { project, ...report }
  if (report.status === 'conflict') {
    output.code = 'ERESOLVE'
    if (canPrompt && input.command === 'fix' && report.fixes.length) {
      process.stderr.write(format(output, color) + '\n\n')
      return selectRepair(report.fixes)
    }
    return print(output, 30)
  }
  if (!apply || (!input.yes && !canPrompt)) return print(output)
  if (canPrompt) {
    process.stderr.write(format({ ...output, apply: null }, color) + '\n\n')
    const answer = await ask('Apply these changes? [y/N] ')
    if (!/^y(es)?$/i.test(answer)) return cancel(0)
  }
  print({ project, ...await apply() })
}

try {
  const input = parse(args)
  command = input.command
  switch (input.command) {
    case 'help':
      print({ status: 'help', ...help(input.topic) })
      break
    case 'brief':
      print({ status: 'brief', brief: help().brief })
      break
    case 'version':
      print({ status: 'version' })
      break
    default:
      await execute(input)
  }
} catch (error) {
  const { code, message, suggestion, exitCode } = problem(error)
  print({ status: 'error', error: true, code, message, suggestion }, exitCode)
}
