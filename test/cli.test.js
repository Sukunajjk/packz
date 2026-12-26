import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { parse } from '../src/commands.js'
import { loadNpm } from '../src/npm.js'
import { run } from '../src/run.js'

const cli = fileURLToPath(new URL('../bin/packz.js', import.meta.url))
const packages = new Map()
let workdir
let server
let registry
let env

// Keep registry metadata, tarballs, caches and every mutation local to this test.
async function publishFixture(name, version, metadata = {}) {
  const tar = createRequire(join(loadNpm().npmPath, 'package.json'))('tar')
  const id = packages.size + '-' + version
  const dir = join(workdir, 'archives', id)
  await mkdir(join(dir, 'package'), { recursive: true })
  const manifest = { name, version, ...metadata }
  await writeFile(join(dir, 'package/package.json'), JSON.stringify(manifest))
  const archive = join(dir, 'pkg.tgz')
  await tar.create({ gzip: true, cwd: dir, file: archive }, ['package'])
  const filename = 'archive-' + id
  packages.set(filename, await readFile(archive))
  const data = packages.get(name) ?? { name, 'dist-tags': {}, versions: {} }
  data['dist-tags'].latest = version
  data.versions[version] = { ...manifest, dist: { tarball: registry + filename } }
  packages.set(name, data)
}

before(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'packz-tests-'))
  server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.slice(1))
    const data = packages.get(path)
    if (Buffer.isBuffer(data)) return res.end(data)
    res.writeHead(data ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'max-age=600' })
    res.end(JSON.stringify(data || { error: 'no such package' }))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  registry = `http://127.0.0.1:${server.address().port}/`
  env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)))
  Object.assign(env, {
    npm_config_registry: registry, npm_config_cache: join(workdir, 'cache'),
    npm_config_userconfig: join(workdir, 'empty.npmrc'), NO_PROXY: '127.0.0.1', CI: '1',
  })
  await publishFixture('widget', '1.0.0')
  await publishFixture('widget', '1.5.0')
  await publishFixture('widget', '2.0.0')
  await publishFixture('adapter', '1.0.0', { peerDependencies: { widget: '^1.0.0' } })
  await publishFixture('adapter', '1.1.0', { peerDependencies: { widget: '^1 || ^2' } })
  await publishFixture('adapter', '2.0.0', { peerDependencies: { widget: '^2' } })
  await publishFixture('@demo/plug', '1.0.0', {
    dependencies: { helper: '1.0.0' },
    hasInstallScript: true, scripts: { postinstall: 'node -e "process.exit(42)"' },
  })
  await publishFixture('helper', '1.0.0')
  await publishFixture('blocker', '1.0.0', { peerDependencies: { adapter: '1.0.0' } })
  await publishFixture('paired', '1.0.0', { peerDependencies: { widget: '^1.0.0' } })
  await publishFixture('paired', '1.5.0', { peerDependencies: { widget: '^1.5.0' } })
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  if (workdir) {
    assert.equal(dirname(await realpath(workdir)), await realpath(tmpdir()))
    await rm(workdir, { recursive: true, force: true, maxRetries: 3 })
  }
})

const conflicting = { adapter: '1.0.0', widget: '2.0.0' }

async function project(data = {}) {
  const path = await mkdtemp(join(workdir, 'example project '))
  await writeFile(join(path, 'package.json'), JSON.stringify({ name: 'app', private: true, ...data }, null, 2))
  return path
}

async function readJson(path, name = 'package.json') {
  return JSON.parse(await readFile(join(path, name), 'utf8'))
}

async function invoke(cwd, args, expectedCode = 0) {
  const result = await new Promise(resolve => {
    execFile(process.execPath, [cli, ...args], { cwd, env, timeout: 25000 }, (err, stdout, stderr) => {
      resolve({ exit: err?.code ?? 0, stdout, stderr })
    })
  })
  assert.equal(result.exit, expectedCode, JSON.stringify(result))
  const output = result.stdout || result.stderr
  assert.equal(result.stdout && result.stderr, '', 'only one stream should contain a result')
  if (args.includes('--human')) return output
  assert.equal(output.trim().split('\n').length, 1)
  const data = JSON.parse(output)
  assert.equal(data.schemaVersion, 1)
  assert.equal(data.ok, expectedCode === 0)
  assert.equal(Boolean(data.error), Boolean(result.stderr))
  return data
}

test('piped help is discoverable and the plain terminal view is readable', async () => {
  const cwd = await project()
  const help = await invoke(cwd, ['--help'])
  assert.equal(help.commands.find(cmd => cmd.name === 'add').writes, true)
  assert.equal((await invoke(cwd, ['doctor', '--help', '--agent'])).commands.length, 1)
  const human = await invoke(cwd, ['--human', '--no-color', '--help'])
  assert.match(human, /packz demo/)
  assert.doesNotMatch(human, /\x1b/)
})

test('argument errors fail before network calls and never echo a token', async () => {
  const cwd = await project()
  const token = 'npm_' + 'x'.repeat(36)
  for (const args of [['add'], ['fix', '--yes'], ['add', 'x', '--dry-run', '-y'], ['add', '../file'],
    ['add', '--invalid'], ['add', token], ['doctor', '--yes'], ['add', 'one', 'one@2']]) {
    const report = await invoke(cwd, [...args, '--json'], 2)
    assert.equal(report.code, 'INVALID_ARGUMENT')
    assert.ok(!JSON.stringify(report).includes(token))
  }
  assert.deepEqual(await readdir(cwd), ['package.json'])
})

test('healthy check, unavailable releases and unsupported managers are distinguishable', async () => {
  const cwd = await project()
  assert.equal((await invoke(cwd, ['doctor', '--offline'])).status, 'healthy')
  assert.equal((await invoke(cwd, ['add', 'missing'], 20)).code, 'E404')
  assert.equal((await invoke(cwd, ['add', 'widget@9'], 20)).code, 'ETARGET')
  assert.equal((await invoke(cwd, ['add', 'uncached', '--offline'], 1)).code, 'ENOTCACHED')
  await writeFile(join(cwd, 'pnpm-lock.yaml'), '')
  assert.equal((await invoke(cwd, ['install', '--yes'], 30)).code, 'UNSUPPORTED_MANAGER')
  assert.deepEqual(await readdir(cwd), ['package.json', 'pnpm-lock.yaml'])
})

test('an unrelated add finds an existing conflict and proposes only verified repairs', async () => {
  const cwd = await project({ dependencies: conflicting })
  const before = await readFile(join(cwd, 'package.json'))
  const result = await invoke(cwd, ['add', '@demo/plug', '--yes'], 30)
  assert.equal(result.origin, 'existing')
  assert.equal(result.conflict.peer.found, '2.0.0')
  assert.deepEqual(result.fixes.map(fix => [fix.name, fix.to, fix.major, fix.verified]),
    [['adapter', '1.1.0', false, true], ['widget', '1.5.0', true, true]])
  const preview = await invoke(cwd, [...result.fixes[0].argv.slice(1), '--dry-run'])
  assert.equal(preview.status, 'preview')
  assert.deepEqual(await readFile(join(cwd, 'package.json')), before)
  assert.deepEqual(await readdir(cwd), ['package.json'])
  const applied = await invoke(cwd, preview.apply.slice(1))
  assert.equal(applied.status, 'applied')
  assert.deepEqual((await readJson(cwd)).dependencies, { adapter: '1.1.0', widget: '2.0.0' })
  assert.equal((await invoke(cwd, ['doctor', '--offline'])).status, 'healthy')
  assert.equal((await invoke(cwd, preview.apply.slice(1), 30)).code, 'STALE_FIX')
})

test('a package that tracks its peer across releases prefers the matching version', async () => {
  const cwd = await project({ dependencies: { paired: '1.0.0', widget: '2.0.0' } })
  const report = await invoke(cwd, ['fix', '--dry-run', '--details'], 30)
  assert.deepEqual(report.fixes.map(fix => [fix.name, fix.to]), [['widget', '1.0.0']])
  assert.ok(report.fixes[0].argv.includes('--details'))
  assert.ok(!report.repro.includes('--details'))
  const preview = await invoke(cwd, report.fixes[0].argv.slice(1))
  assert.equal(preview.operations.length, 2)
})

test('all proposed changes are tested against other peers', async () => {
  const cwd = await project({ dependencies: { ...conflicting, blocker: '1.0.0' } })
  const report = await invoke(cwd, ['fix', '--dry-run'], 30)
  assert.deepEqual(report.fixes.map(fix => fix.name), ['widget'])
  assert.equal((await invoke(cwd, ['fix', 'adapter@1.1.0', '--yes'], 30)).code, 'FIX_REJECTED')
  assert.deepEqual((await readJson(cwd)).dependencies, { ...conflicting, blocker: '1.0.0' })
  assert.deepEqual(await readdir(cwd), ['package.json'])
})

test('introduced conflicts retain the original request and can be reproduced in isolation', async () => {
  const cwd = await project({ dependencies: { widget: '2.0.0' }, description: 'private project data' })
  const report = await invoke(cwd, ['add', 'adapter@1.0.0', '-D', '--json'], 30)
  assert.equal(report.origin, 'introduced')
  const fix = report.fixes[0]
  assert.deepEqual(fix.argv, ['packz', 'add', 'adapter@1.1.0', '--save-dev', '--save-exact'])
  assert.equal((await invoke(cwd, fix.argv.slice(1))).status, 'preview')
  const repro = await invoke(cwd, report.repro.slice(1))
  assert.equal(repro.status, 'reproduced')
  assert.deepEqual(repro.reproduction.manifest.dependencies, conflicting)
  assert.doesNotMatch(JSON.stringify(repro), /private project data/)
  assert.deepEqual(await readdir(cwd), ['package.json'])
})

test('batch add shows an exact plan, ignores scripts, explains indirect dependencies and retries offline', async () => {
  const cwd = await project({ scripts: { postinstall: 'node -e "process.exit(42)"' } })
  const request = ['add', '@demo/plug', 'widget@^1', '-DE']
  const report = await invoke(cwd, request)
  assert.equal(report.status, 'preview')
  assert.deepEqual(report.packages.map(pkg => pkg.saveAs), ['1.0.0', '1.5.0'])
  assert.equal(report.installScripts, 1)
  assert.deepEqual(await readdir(cwd), ['package.json'])
  const applied = await invoke(cwd, report.apply.slice(1))
  assert.equal(applied.changes.added, 3)
  assert.deepEqual((await readJson(cwd)).devDependencies, { '@demo/plug': '1.0.0', widget: '1.5.0' })
  const lock = await readJson(cwd, 'package-lock.json')
  assert.equal(lock.packages['node_modules/helper'].version, '1.0.0')
  const why = await invoke(cwd, ['why', 'helper', '--offline'])
  assert.equal(why.direct, null)
  assert.deepEqual(why.copies[0].path.map(step => step.name), ['@demo/plug', 'helper'])
  const repeat = await invoke(cwd, [...request, '--yes', '--offline'])
  assert.deepEqual(repeat.changes, { added: 0, changed: 0, removed: 0 })
  assert.deepEqual(await readJson(cwd, 'package-lock.json'), lock)
})

test('resolution and installation skip npm project extensions as well as lifecycle scripts', async () => {
  const cwd = await project()
  await writeFile(join(cwd, '.npm-extension.cjs'), 'throw new Error("Unexpected npm extension execution")')
  const preview = await invoke(cwd, ['add', 'widget', '--dry-run'])
  assert.equal(preview.status, 'preview')
  assert.deepEqual(await readdir(cwd), ['.npm-extension.cjs', 'package.json'])
  assert.equal((await invoke(cwd, preview.apply.slice(1))).status, 'applied')
  assert.equal((await invoke(cwd, ['doctor', '--offline'])).status, 'healthy')
})

test('the selected workspace is the only manifest changed and owns the dependency', async () => {
  const cwd = await project({ workspaces: ['packages/*'] })
  const site = join(cwd, 'packages/website')
  await mkdir(site, { recursive: true })
  await writeFile(join(site, 'package.json'), JSON.stringify({ name: '@demo/site', version: '1.0.0' }))
  const before = await readJson(cwd)
  const report = await invoke(cwd, ['add', 'widget@1.5.0', '-w', '@demo/site', '--yes'])
  assert.equal(report.project.workspace, '@demo/site')
  assert.deepEqual(await readJson(cwd), before)
  assert.deepEqual((await readJson(site)).dependencies, { widget: '^1.5.0' })
  assert.equal((await readJson(cwd, 'package-lock.json')).packages['packages/website'].dependencies.widget, '^1.5.0')
  const why = await invoke(site, ['explain', 'widget'])
  assert.equal(why.project.workspace, '@demo/site')
  assert.equal(why.copies[0].version, '1.5.0')
  assert.equal((await invoke(cwd, ['doctor', '-w', 'unknown'], 20)).code, 'UNKNOWN_WORKSPACE')
})

test('guard against stale inputs and competing writers, including changes after preview', async () => {
  const cwd = await project()
  const plan = await run(parse(['install', '--cwd', cwd, '--offline']))
  const second = await run(parse(['install', '--cwd', cwd, '--offline']))
  await plan.apply()
  await assert.rejects(second.apply(), { code: 'PROJECT_CHANGED' })
  const file = join(cwd, 'package.json')
  const next = await run(parse(['install', '--cwd', cwd, '--offline']))
  await writeFile(file, '{"name":"changed"}')
  await assert.rejects(next.apply(), { code: 'PROJECT_CHANGED' })
  assert.deepEqual(await readJson(cwd), { name: 'changed' })
  await writeFile(join(cwd, '.packz.lock'), 'held')
  assert.equal((await invoke(cwd, ['install', '--yes'], 30)).code, 'PROJECT_BUSY')
  assert.equal(await readFile(join(cwd, '.packz.lock'), 'utf8'), 'held')
})

test('malformed input never leaks raw project data or triggers parent project installs', async () => {
  const cwd = await project()
  const manifest = join(cwd, 'package.json')
  await writeFile(manifest, '{"private":"do-not-print",')
  const result = await invoke(cwd, ['doctor', '--json'], 2)
  assert.equal(result.code, 'INVALID_JSON')
  assert.doesNotMatch(JSON.stringify(result), /do-not-print/)
  await writeFile(manifest, '{"dependencies":{"bad":42}}')
  assert.equal((await invoke(cwd, ['doctor'], 2)).code, 'INVALID_MANIFEST')
  await mkdir(join(cwd, 'empty'))
  assert.equal((await invoke(cwd, ['install', '--yes', '--cwd', 'empty'], 20)).code, 'NO_PROJECT')
})

test('a non-npm packageManager field stops writes even without a lockfile', async () => {
  const cwd = await project({ packageManager: 'yarn@4.0.0' })
  assert.equal((await invoke(cwd, ['add', 'widget', '-y'], 30)).code, 'UNSUPPORTED_MANAGER')
  assert.deepEqual(await readdir(cwd), ['package.json'])
})

test('a reviewed plan detects unrelated edits between processes before applying', async () => {
  const cwd = await project()
  const preview = await invoke(cwd, ['add', '@demo/plug', '--details'])
  assert.equal(preview.operations.length, 2)
  assert.deepEqual(preview.changes, { added: 2, changed: 0, removed: 0 })
  assert.ok(preview.apply.includes(preview.planId))
  const next = await invoke(cwd, ['add', '@demo/plug', '--dry-run'])
  assert.equal(next.planId, preview.planId)
  await writeFile(join(cwd, 'package.json'), '{"name":"app","version":"1.0.0"}')
  const stale = await invoke(cwd, preview.apply.slice(1), 30)
  assert.equal(stale.code, 'PLAN_CHANGED')
  assert.deepEqual(await readdir(cwd), ['package.json'])
  const refreshed = await invoke(cwd, ['add', '@demo/plug', '--details'])
  const commit = await invoke(cwd, refreshed.apply.slice(1))
  assert.equal(commit.planId, refreshed.planId)
  assert.deepEqual(commit.operations, refreshed.operations)
  assert.deepEqual(commit.changes, refreshed.changes)
  const installed = await invoke(cwd, ['install', '--dry-run', '--offline'])
  assert.deepEqual(installed.changes, { added: 0, removed: 0, changed: 0 })
})
