export class PackzError extends Error {
  constructor(code, message, suggestion, exitCode = 1) {
    super(message)
    this.code = code
    this.suggestion = suggestion
    this.exitCode = exitCode
  }
}

export function usage(message, suggestion = 'Run packz --help for usage and examples.') {
  throw new PackzError('INVALID_ARGUMENT', message, suggestion, 2)
}

// Registry and filesystem errors may include credentials, paths or raw server responses.
// Only return fields that callers can act on.
export function problem(error) {
  if (error instanceof PackzError) return error
  const code = error.code
  switch (code) {
    case 'ENOTCACHED':
      return new PackzError(code, 'The npm cache is missing required data.',
        'Retry online to populate the cache, then use --offline.')
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'ETIMEDOUT':
    case 'FETCH_ERROR':
    case 'E503':
    case 'E502':
    case 'E429':
      return new PackzError(code, 'Packz could not reach the npm registry.',
        'Check your network and npm registry settings, or try --offline.')
    case 'E401':
    case 'E403':
    case 'EOTP':
    case 'ENEEDAUTH':
    case 'ERR_INVALID_AUTH':
      return new PackzError(code, 'The registry rejected npm authentication.',
        'Check registry access with npm whoami and review your .npmrc.', 10)
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new PackzError(code, 'Access to a required file was denied.',
        'Check permissions on the project and npm cache.', 11)
    case 'ETARGET':
    case 'E404':
    case 'ENOVERSIONS': {
      const name = safeName(error.pkgid?.split(/(?<!^)@/)[0])
      const target = name ? ` for ${name}` : ''
      return new PackzError(code, `No matching release found${target}.`,
        'Check the package name, version, registry and access permissions.', 20)
    }
    case 'EJSONPARSE':
    case 'EINVALIDPACKAGENAME':
    case 'EINVALIDTAGNAME':
    case 'EINVALIDPACKAGETARGET':
    case 'EUNSUPPORTEDPROTOCOL':
    case 'EOVERRIDE':
      return new PackzError(code, 'npm could not use a dependency declaration.',
        'Review package.json, including dependency versions and overrides.', 2)
    case 'EBADENGINE':
    case 'EBADPLATFORM':
      return new PackzError(code, 'A package is incompatible with this environment.',
        'Check the supported Node.js version, operating system and architecture.', 30)
    case 'EINTEGRITY':
      return new PackzError(code, 'The package failed npm’s integrity check.',
        'Verify the registry and lockfile before retrying.')
    default: {
      const label = /^[A-Z][A-Z0-9_]{1,48}$/.test(code) ? code : 'RESOLUTION_FAILED'
      return new PackzError(label, 'Packz could not complete this operation.',
        'Check the project with npm install --dry-run --ignore-scripts and compare the error code.')
    }
  }
}

export function safeName(value) {
  if (typeof value !== 'string' || value.length > 214) return null
  return /^(?:@[\w.-]+\/)?[a-zA-Z0-9~-][a-zA-Z0-9._~-]*$/.test(value) ? value : null
}
