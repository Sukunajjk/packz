import { access, lstat, open, readFile, realpath, stat, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { PackzError } from './errors.js'

const foreignLocks = ['yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'bun.lock', 'bun.lockb']
const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']

export function declaration(manifest, name) {
  for (const section of sections) {
    if (Object.hasOwn(manifest[section] || {}, name)) {
      return { section, range: manifest[section][name] }
    }
  }
  return null
}

async function readOptional(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function parseJson(source, file) {
  try {
    const data = JSON.parse(source.replace(/^\uFEFF/, ''))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {
    // Avoid including fragments of the input in the error.
  }
  throw new PackzError('INVALID_JSON', `Invalid ${file}.`, 'Use a JSON object with double-quoted keys and no trailing commas.', 2)
}

function missingProject() {
  throw new PackzError('NO_PROJECT', 'Could not find package.json.',
    'Run Packz in an npm project, pass --cwd <directory> or try packz demo.', 20)
}

function parseManifest(source) {
  if (source === null) missingProject()
  const manifest = parseJson(source, 'package.json')
  for (const section of sections) {
    const value = manifest[section]
    if (value === undefined) continue
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.values(value).some(range => typeof range !== 'string')) {
      throw new PackzError('INVALID_MANIFEST', `Invalid ${section} in package.json.`,
        'Map each package name to a version string.', 2)
    }
  }
  if (manifest.packageManager && !/^npm(?:@|$)/.test(manifest.packageManager)) {
    throw new PackzError('UNSUPPORTED_MANAGER', 'This project declares a different package manager.',
      'Use the manager declared in package.json. Packz currently supports npm projects.', 30)
  }
  return manifest
}

async function fileInfo(file) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function checkManager(root) {
  const locks = await Promise.all(foreignLocks.map(file => fileInfo(join(root, file))))
  if (locks.some(Boolean)) {
    const name = foreignLocks[locks.findIndex(Boolean)]
    throw new PackzError('UNSUPPORTED_MANAGER', `Found ${name} in this project.`,
      'Use the project’s existing package manager. Packz currently supports npm lockfiles.', 30)
  }
}

export async function openProject(input, npm) {
  const cwd = await realpath(resolve(input.cwd ?? '.')).catch(error => {
    if (!['ENOTDIR', 'ENOENT'].includes(error.code)) throw error
    throw new PackzError('NO_DIRECTORY', 'Project directory not found.', 'Check --cwd.', 20)
  })
  if (!(await stat(cwd)).isDirectory()) {
    throw new PackzError('NO_DIRECTORY', 'Expected a project directory.', 'Check --cwd.', 2)
  }
  if (input.cwd && !(await fileInfo(join(cwd, 'package.json')))) missingProject()

  const config = new npm.Config({
    ...npm.definitions, npmPath: npm.npmPath, cwd, env: { ...process.env },
    argv: [process.execPath, 'packz', '--no-global'],
  })
  await config.load()
  const root = config.localPrefix
  const files = new Map()
  async function capture(file) {
    const value = await readOptional(file)
    files.set(file, value)
    return value
  }

  const rootManifest = parseManifest(await capture(join(root, 'package.json')))
  await checkManager(root)
  const lockfiles = ['npm-shrinkwrap.json', 'package-lock.json']
  const lockData = await Promise.all(lockfiles.map(name => capture(join(root, name))))
  const lockIndex = lockData.findIndex(source => source !== null)
  const lockfile = lockfiles[lockIndex] ?? null
  if (lockfile) parseJson(lockData[lockIndex], lockfile)

  const members = rootManifest.workspaces
    ? await npm.mapWorkspaces({ cwd: root, pkg: rootManifest })
    : new Map()
  const implicit = config.get('workspace', 'default')?.[0]
  const inferred = [...members].find(([, path]) => path === implicit)?.[0]
  const workspace = input.workspace ?? inferred ?? null
  if ((workspace && !members.has(workspace)) || (!workspace && implicit)) {
    throw new PackzError('UNKNOWN_WORKSPACE', 'Could not select that npm workspace.',
      'Pass the workspace package name with --workspace, or run from the project root.', 20)
  }
  let manifest = rootManifest
  const target = workspace ? members.get(workspace) : root
  for (const path of members.values()) {
    const location = relative(root, await realpath(path))
    if (/^\.\.(?:[\\/]|$)/.test(location) || isAbsolute(location)) {
      throw new PackzError('EXTERNAL_WORKSPACE', 'A workspace is outside the project root.',
        'Use a project with workspaces inside its root directory.', 30)
    }
    const member = parseManifest(await capture(join(path, 'package.json')))
    if (path === target) manifest = member
  }
  if (workspace) await checkManager(target)

  const flat = config.flat
  const offline = input.offline || flat.offline
  const options = {
    ...flat,
    path: root, workspaces: workspace ? [workspace] : [], includeWorkspaceRoot: false,
    workspacesEnabled: true, npmVersion: npm.version, nodeVersion: process.version,
    packumentCache: new Map(), offline,
    fetchRetries: 1, fetchRetryMintimeout: 500, fetchTimeout: 15000,
    audit: false, fund: false, global: false,
    // We override the flattened config, so also set npm 12's separate extension flag.
    ignoreScripts: true, ignoreExtension: true, foregroundScripts: false,
    // Older pacote releases launch a separate install to prepare Git dependencies.
    npmInstallCmd: ['install', '--ignore-scripts', '--no-audit', '--no-fund'],
    git: offline ? false : flat.git,
    force: false, legacyPeerDeps: false, strictPeerDeps: true,
    packageLock: true, packageLockOnly: false, dryRun: false,
    save: true, saveType: null, saveBundle: false,
  }
  const info = { manager: 'npm', npmVersion: npm.version, lockfile, workspace, offline: options.offline }
  return { root, target, manifest, options, info, files, members, npm }
}

// A prompt or a slow registry request gives another process time to edit the
// dependency graph. Acquire the writer lock first, then compare every input.
export async function withProjectLock(project, action) {
  const lockPath = join(project.root, '.packz.lock')
  const handle = await open(lockPath, 'wx').catch(error => {
    if (error.code !== 'EEXIST') throw error
    throw new PackzError('PROJECT_BUSY', 'Another install holds .packz.lock.',
      'Wait for it to finish. If it stopped unexpectedly, check the project before clearing the lock.', 30)
  })
  try {
    await handle.writeFile(String(process.pid))
    await checkManager(project.root)
    if (project.target !== project.root) await checkManager(project.target)
    for (const path of [project.root, ...project.members.values()]) {
      const modules = await fileInfo(join(path, 'node_modules'))
      if (modules && !modules.isDirectory()) {
        throw new PackzError('UNSAFE_TARGET', 'npm would replace a link or file named node_modules.',
          'Review the node_modules location before installing.', 30)
      }
    }
    for (const [file, contents] of project.files) {
      const info = await fileInfo(file)
      if (info && !info.isFile()) {
        throw new PackzError('UNSAFE_TARGET', 'Expected a regular manifest or lockfile.',
          'Check for symlinks in your project metadata.', 30)
      }
      if (await readOptional(file) !== contents) {
        throw new PackzError('PROJECT_CHANGED', 'A manifest or lockfile changed during resolution.',
          'Run the command again to check the new dependency graph.', 30)
      }
      if (info) await access(file, constants.W_OK)
    }
    return await action()
  } finally {
    await handle.close()
    await unlink(lockPath)
  }
}
