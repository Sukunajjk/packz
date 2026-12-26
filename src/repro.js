import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveTree, sameConflict } from './resolver.js'
import { declaration } from './project.js'

export async function withFixture(manifest, run) {
  const directory = await mkdtemp(join(tmpdir(), 'packz-'))
  const file = join(directory, 'package.json')
  try {
    await writeFile(file, JSON.stringify(manifest), { flag: 'wx' })
    return await run(directory)
  } finally {
    await unlink(file).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    await rmdir(directory)
  }
}

export const demoManifest = {
  name: 'packz-calendar-demo',
  private: true,
  dependencies: { 'react-day-picker': '8.10.1', 'date-fns': '4.1.0' },
}

export async function reproduce(project, conflict) {
  if (conflict.type !== 'peer' || !conflict.peer.found) return null
  const { dependent, peer } = conflict
  for (const name of [dependent.name, peer.name]) {
    const dep = declaration(project.manifest, name)
    if (project.members.has(name) || (dep && !project.npm.semver.validRange(dep.range))) return null
  }
  // Never copy a project manifest, lockfile, npmrc, paths or scripts into a report.
  const manifest = {
    name: 'packz-repro', private: true,
    dependencies: { [dependent.name]: dependent.version, [peer.name]: peer.found },
  }
  return withFixture(manifest, async path => {
    const isolated = {
      ...project, target: path, info: { workspace: null },
      options: { ...project.options, path, workspaces: [] },
    }
    const result = await resolveTree(isolated)
    if (!sameConflict(conflict, result.conflict)) return null
    return {
      verified: true, manifest,
      argv: ['npm', 'install', '--dry-run', '--strict-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'],
      node: process.version, npm: project.npm.version,
    }
  })
}
