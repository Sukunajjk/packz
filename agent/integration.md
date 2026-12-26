# Integrating Packz with a coding agent

Use `packz --brief --human` for a short instruction to give an agent. Use `packz --help --json` to discover command arguments, flags, write capabilities and exit codes. `packz add --help --json` narrows discovery to one command.

## Read the result

Use `--json` or its alias `--agent` on every invocation. Both disable prompts. Capture stdout, stderr and the process exit code separately, even when the exit code is nonzero.

Packz emits one JSON object on one stream. Schema version 1 includes `schemaVersion`, `version` (the CLI version), `command`, `ok` and `status`. An early argument error can have a null `command`. Project reports include the npm version, selected workspace, lockfile name and offline setting under `project`.

| Exit | Stream | Meaning |
| --- | --- | --- |
| 0 | stdout | Success. Check `status` to distinguish a preview from an applied install. |
| 1 | stderr | Operation failed, including network or cache errors. |
| 2 | stderr | Invalid arguments, manifest or configuration. |
| 10 | stderr | Registry authentication or access failed. |
| 11 | stderr | Filesystem access failed. |
| 20 | stderr | Missing project, workspace, npm installation, package or version. |
| 30 | stdout | `status: "conflict"` with `code: "ERESOLVE"`. Inspect the report. |
| 30 | stderr | A precondition failed. Inspect `code`, `message` and `suggestion`. |

Error objects on stderr have `status: "error"`, `error: true` and `ok: false`. A conflict also has `ok: false` and carries the diagnosis on stdout. Stop on an unknown schema, malformed output or an unexpected process termination.

## Preview, review and apply

1. **Check the baseline.** Run `packz doctor --json`. A `healthy` result means npm could resolve the tree. For a proposed dependency, run `packz add zod --dry-run --details --json`. Use `packz install --dry-run --details --json` for the current manifest.
2. **Handle conflicts.** Read `conflict.type`. A `peer` report names the `dependent` and gives `peer.name`, `peer.required`, `peer.found` and `peer.optional`. A generic `resolution` report has less detail. Inspect `origin` and `warnings` before choosing a repair.
3. **Review a candidate.** Each entry in `fixes` describes one verified version change, including `from`, `to`, `direction` and `major`. Check the target and arguments. Run the selected `argv` with `--dry-run`, `--details` and `--json`, adding each flag only once. An empty list means there is no verified suggestion in this report. `searched` indicates whether Packz tried to find one.
4. **Inspect the preview.** For `status: "preview"`, show `packages` (including `previous`, `saveAs` and `section`), `changes`, any detailed `operations`, `installScripts` and `warnings`. Even when the module counts are zero, an install can write a lockfile. Get authorization for the specific plan.
5. **Apply the reviewed plan.** Use the same project directory, workspace and npm environment. Pass the preview’s `apply` array with `--json` appended. It already contains `--yes --expect <planId>`. Require `status: "applied"` and the reviewed `planId`. On `PLAN_CHANGED`, `PROJECT_CHANGED`, `STALE_FIX` or `FIX_REJECTED`, get a fresh preview and review it again. On `PROJECT_BUSY`, wait for the other writer to finish.
6. **Verify the application.** Inspect the manifest and lockfile diff, run `packz doctor --json` and run the project’s tests. Packz skips lifecycle scripts, so account for any required build steps.

When `origin` is `existing`, repair the current project first, then retry the original request. For `introduced`, the suggested `add` carries the request forward and can pin several packages. For `unknown`, check the baseline separately before changing anything.

## Run the CLI from Node.js

Suggested arrays include `"packz"` as their first element. Resolve that name to a trusted Packz installation. Pass the remaining arguments directly to a process API with the shell disabled. Check that the command, target, packages and flags match the intended operation before using an array.

Save this preview example as `review.mjs` and run `node review.mjs /absolute/path/to/packz/bin/packz.js` from the project to inspect. It also works with the installed `node_modules/packz/bin/packz.js` file. Invoking Node directly avoids platform-specific shell shims.

```js
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const cli = resolve(process.argv[2])

function packz(args) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [cli, ...args, '--json'], {
    encoding: 'utf8', shell: false, maxBuffer: 8 * 1024 * 1024,
  })
  if (error) throw error
  if (status === null || Boolean(stdout.trim()) === Boolean(stderr.trim())) {
    throw new Error('Expected one Packz result stream')
  }
  const result = JSON.parse(stdout || stderr)
  if (result.schemaVersion !== 1 || result.ok !== (status === 0)) {
    throw new Error('Unexpected Packz response')
  }
  return { status, result }
}

const { status, result } = packz(['install', '--dry-run', '--details'])
if (result.status === 'conflict') {
  console.log(result.origin, result.conflict, result.fixes)
} else if (result.status === 'preview') {
  console.log(result.planId, result.packages, result.operations, result.warnings)
} else {
  console.error(result.code, result.message, result.suggestion)
}
process.exitCode = status
```

After approving a preview, the equivalent call in the same integration is `packz(result.apply.slice(1))`. The helper supplies the executable and `--json`. Keep the plan ID intact. A bare `--yes` authorizes the newly resolved plan without comparing it to an earlier preview.

## Investigate and reproduce

- `packz explain <name> --json` returns `explained` with the source, direct declaration if present, and a path to each reachable copy.
- A conflict can include a `repro` argument array. A successful `reproduced` result contains `reproduction.manifest`, `reproduction.argv`, and the Node and npm versions. Run the npm command only in an empty directory containing that manifest. Check package names, versions and paths before sharing any report.
- `packz demo --json` returns `demo` with example repairs. Use the project’s own diagnosis to obtain actionable repair arguments.

[Back to the CLI guide](../README.md)
