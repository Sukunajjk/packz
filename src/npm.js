import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { PackzError } from './errors.js'

// Use a single npm installation for config, registry metadata and tree resolution.
// Resolve relative to npm's entry point, never relative to the project being inspected.
function* npmLocations() {
  const { npm_execpath, APPDATA, PATH } = process.env
  if (npm_execpath && isAbsolute(npm_execpath)) yield npm_execpath
  if (process.platform === 'win32' && APPDATA) {
    yield join(APPDATA, 'npm/node_modules/npm/bin/npm-cli.js')
  }
  const nodeBin = dirname(process.execPath)
  for (const bin of new Set([nodeBin, ...(PATH || '').split(delimiter)])) {
    if (!isAbsolute(bin)) continue
    if (process.platform === 'win32') {
      yield join(bin, 'node_modules/npm/bin/npm-cli.js')
    } else {
      yield join(bin, 'npm')
      yield resolve(bin, '../lib/node_modules/npm/bin/npm-cli.js')
    }
  }
}

export function loadNpm() {
  for (const candidate of npmLocations()) {
    try {
      const entry = realpathSync(candidate)
      if (!/[\\/]bin[\\/]npm-cli\.js$/.test(entry)) continue
      const npmPath = dirname(dirname(entry))
      const pkg = JSON.parse(readFileSync(join(npmPath, 'package.json'), 'utf8'))
      if (pkg.name !== 'npm' || parseInt(pkg.version, 10) < 10) continue
      const require = createRequire(entry)
      return {
        npmPath,
        version: pkg.version,
        Config: require('@npmcli/config'),
        definitions: require('@npmcli/config/lib/definitions'),
        mapWorkspaces: require('@npmcli/map-workspaces'),
        Arborist: require('@npmcli/arborist'),
        Diff: require('@npmcli/arborist/lib/diff.js'),
        pacote: require('pacote'),
        semver: require('semver'),
        parseSpec: require('npm-package-arg'),
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) {
        throw error
      }
    }
  }
  throw new PackzError('NPM_UNAVAILABLE', 'Packz needs a standard npm 10+ installation.',
    'Install npm with Node.js, check npm --version and try again from the same shell.', 20)
}
