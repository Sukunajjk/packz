# ![Packz — Resolve npm peer conflicts](https://raw.githubusercontent.com/Sukunajjk/packz/main/.github/packz.png)

[![Packz checks](https://github.com/Sukunajjk/packz/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Sukunajjk/packz/actions/workflows/ci.yml)
&nbsp; [v0.1.0](https://github.com/Sukunajjk/packz/releases/tag/v0.1.0) · [Commands](#commands) · [Agent guide](agent/integration.md)

**Packz** explains why npm stopped with `ERESOLVE`. It checks whether the conflict already existed, tests candidate versions against your project, and previews the install. Use it interactively or get one JSON result for a coding agent or CI job.

## Install and try it

You’ll need Node.js 20.17.0 or later with a compatible npm 10+ installation. Packz uses the resolver bundled with npm.

Download [packz-0.1.0.tgz](https://github.com/Sukunajjk/packz/releases/download/v0.1.0/packz-0.1.0.tgz), then run these commands in the download folder.

```sh
npm install --global ./packz-0.1.0.tgz
packz demo
```

<details>
<summary>Install directly from GitHub or run from source</summary>

Install the release in one command.

```sh
npm install --global https://github.com/Sukunajjk/packz/releases/download/v0.1.0/packz-0.1.0.tgz
```

From a checkout, you can run the CLI directly or use `npm pack` to build the tarball.

```sh
node bin/packz.js demo
node bin/packz.js doctor --cwd /absolute/path/to/project
```

</details>

## A real peer conflict

`packz demo` creates a temporary project where `react-day-picker@8.10.1` requires `date-fns` in the range `^2.28.0 || ^3.0.0`, but the project uses 4.1.0. It checks the tree with your npm registry and cache, then removes the project. One run found two verified repairs.

| If you need to keep | Package to change | From → To |
| --- | --- | --- |
| `date-fns` 4 | `react-day-picker` | 8.10.1 → 9.14.0 |
| The v8 calendar API | `date-fns` | 4.1.0 → 3.6.0 |

Both options cross a major version. Check the affected APIs and run your application tests after installing.

<details>
<summary>See the terminal output</summary>

```text
Peer conflict  react-day-picker@8.10.1 needs date-fns ^2.28.0 || ^3.0.0
               Found date-fns@4.1.0

Verified with npm resolution
  1. react-day-picker  8.10.1 → 9.14.0  major version change
  2. date-fns  4.1.0 → 3.6.0  major version change
```

</details>

## Resolve a conflict

Start in your npm project. Check the existing dependency tree, then preview a proposed addition.

```sh
packz doctor
packz add zod --dry-run --details
```

**Existing conflict.** Run `packz fix --details`. Enter a number to preview a repair, then type `y` or `yes` to install it. Press Enter at either prompt to cancel. Retry the original add after repairing the project.

**New conflict.** Review the suggested `packz add` commands. They carry the original request forward with a compatible version. Check every package in a batch because `--save-exact` pins all requested versions.

**Verified** means npm resolved the candidate dependency tree with strict peer checks. Packz tries a limited set of stable releases for eligible direct or requested packages. A working resolution can still require application changes.

## Commands

| Command | Use |
| --- | --- |
| `packz doctor` | Check whether the project resolves. Use `--no-fixes` to skip the release search. |
| `packz add <package...>` | Resolve up to 32 registry packages together. Accepts names, tags, versions and semver ranges. |
| `packz install` | Preview or install the dependencies already declared in the project. |
| `packz fix` | List verified repairs and, in a terminal, select one to preview. |
| `packz fix <name@version>` | Recheck a specific repair against the current conflict and pin that exact release. |
| `packz explain <name>` | Show a shortest dependency path to each copy using the lockfile, falling back to `node_modules` when there is no lockfile. |
| `packz repro [package...]` | Try to reproduce the same conflict with two packages in isolation. Print a small manifest and an npm command on success. |
| `packz demo` | Explore the calendar conflict in a temporary directory. |

`i` aliases `install`, `install` with package arguments invokes `add`, and `why` aliases `explain`. Use `packz <command> --help` for that command’s flags.

```sh
packz add -DE typescript '@types/node' --dry-run
packz add 'react@^19' react-dom -w '@acme/site' --dry-run
packz install --details
packz explain react --offline
packz repro 'react-dom@19'
```

## What an install can change

- **Preview first.** `--dry-run` skips prompts and project writes. Packz may fetch registry metadata and populate npm’s cache. Use `--offline` to rely on cached data.
- **Choose the target.** Use `--cwd` with a directory containing `package.json` or `-w` with a workspace package name. Workspace installs can update the shared root lockfile and hoisted modules. Packz checks for other package managers’ declarations and lockfiles.
- **Review the plan.** `--details` lists individual changes to `node_modules`. For `add`, `-D` saves development dependencies and `-E` pins resolved versions. The preview also shows the planned manifest entries.
- **Apply deliberately.** `--yes` skips confirmation. The preview’s apply command includes `--expect` with a plan ID so Packz can reject a changed plan. A temporary `.packz.lock` coordinates Packz writers. For repairs, `--yes` requires an exact `name@version`.
- **Check the result.** Packz skips install lifecycle scripts and npm project extension hooks. Packages that need a build step may require separate setup. Run `packz doctor` and your project’s tests after installation.

## Agents and CI

Piped stdout defaults to JSON. `--json` and `--agent` request JSON explicitly and disable prompts. Use `--human` for text in a pipe and `--no-color` for plain terminal output.

```sh
packz --brief
packz --help --json
packz doctor --json
packz add zod --dry-run --details --json
```

A conflict exits with **30** and writes a report to **stdout**. Operational errors use **stderr** and can also exit with 30. Read both streams separately. The [agent integration guide](agent/integration.md) covers exit codes, suggested argument arrays, and applying a reviewed plan.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run verify:package
```

The integration suite uses a loopback registry, generated packages and temporary projects. The package check inspects the tarball, installs it offline in a clean consumer project, runs the generated command, and exercises a preview and apply cycle. Both checks clean up their temporary files.
