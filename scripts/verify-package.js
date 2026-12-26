import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadNpm } from '../src/npm.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = loadNpm()
const npmCli = join(npm.npmPath, 'bin/npm-cli.js')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const consumer = await mkdtemp(join(root, '.packz-qa-consumer-'))

// Use an empty cache so registry downloads and a previous install cannot mask
// missing files. Exercise the same npm installation as the integration suite.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)))
env.npm_config_cache = join(consumer, 'cache')
env.npm_config_userconfig = join(consumer, 'empty.npmrc')
env.npm_execpath = npmCli

function run(cwd, args) {
  return execFileSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 60000 })
}

function runNpm(cwd, ...args) {
  return run(cwd, [npmCli, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', ...args])
}

try {
  const packed = runNpm(root, 'pack', '--json', '--pack-destination', consumer)
  // npm 10 and 11 return an array. npm 12 keys its result by package name.
  const [archive] = Object.values(JSON.parse(packed))
  assert.equal(archive.name, manifest.name)
  assert.equal(archive.version, manifest.version)
  const files = archive.files.map(file => file.path)
  const sources = (await readdir(join(root, 'src'))).filter(name => name.endsWith('.js'))
  const expected = [
    'README.md', 'package.json', manifest.bin.packz, 'agent/brief.md', 'agent/integration.md',
    ...sources.map(name => 'src/' + name),
  ]
  assert.deepEqual(files.sort(), expected.sort(), 'Unexpected package contents')

  await writeFile(join(consumer, 'package.json'), JSON.stringify({
    name: 'packz-consumer', private: true, scripts: { check: 'packz --version --json' },
  }))
  runNpm(consumer, 'install', './' + archive.filename)
  const executable = process.platform === 'win32' ? 'packz.cmd' : 'packz'
  await access(join(consumer, 'node_modules/.bin', executable))
  const version = JSON.parse(runNpm(consumer, 'run', '--silent', 'check'))
  assert.equal(version.status, 'version')
  assert.equal(version.version, manifest.version)

  const bin = join(consumer, 'node_modules', manifest.name, manifest.bin.packz)
  function packz(...args) {
    const result = JSON.parse(run(consumer, [bin, ...args, '--json']))
    assert.equal(result.ok, true)
    assert.equal(result.schemaVersion, 1)
    return result
  }

  const help = packz('--help')
  assert.ok(help.commands.some(command => command.name === 'doctor'))
  assert.equal(packz('--brief').brief, help.brief)
  const installed = packz('explain', 'packz', '--offline')
  assert.equal(installed.copies[0].version, manifest.version)
  const preview = packz('install', '--dry-run', '--offline', '--details')
  assert.equal(preview.status, 'preview')
  assert.deepEqual(preview.operations, [])
  const applied = packz(...preview.apply.slice(1))
  assert.equal(applied.status, 'applied')
  assert.equal(applied.planId, preview.planId)
  assert.equal(packz('doctor', '--offline').status, 'healthy')
  console.log(`Verified ${archive.filename} with npm ${npm.version} on Node ${process.version} (${files.length} files).`)
} finally {
  assert.equal(dirname(await realpath(consumer)), await realpath(root))
  await rm(consumer, { recursive: true, force: true, maxRetries: 3 })
}
