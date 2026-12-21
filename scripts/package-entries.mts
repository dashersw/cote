import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, relative, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
const compile = (config: string) =>
  execFileSync(process.execPath, [tsc, '-p', config], { stdio: 'inherit' })
const frontend = 'src/monitoring-tool/frontend'
rmSync('dist', { recursive: true, force: true })
compile('tsconfig.json')
if (process.argv.includes('--test')) {
  compile('tsconfig.test.json')
  cpSync(frontend, join('dist/check', frontend), { recursive: true })
}

const {
  name,
  version,
  description,
  keywords,
  author,
  license,
  repository,
  engines,
  dependencies,
} = JSON.parse(readFileSync('package.json', 'utf8'))
const manifest = {
  name,
  version,
  description,
  keywords,
  author,
  license,
  repository,
  engines,
  dependencies,
  main: 'src/index.js',
  types: 'src/index.d.ts',
  files: ['src', 'lib', 'internal', 'docs', 'CHANGELOG.md'],
}

for (const path of ['README.md', 'LICENSE', 'CHANGELOG.md', 'docs', frontend])
  cpSync(path, join('dist', path), { recursive: true })
cpSync(frontend, join('dist/internal', frontend), { recursive: true })

const named = new Set([
  'src/contracts',
  'src/transport',
  'src/components/error-protocol',
  'src/components/framing',
  'src/components/instance',
])
for (const entry of [
  'src/contracts',
  'src/transport',
  'src/index',
  'src/options-builder',
  'src/drain',
  'src/id',
  'src/monitoring-tool/index',
  ...readdirSync('src/components')
    .filter(name => name.endsWith('.ts'))
    .map(name => 'src/components/' + name.slice(0, -3)),
  'lib/log-suppress',
]) {
  const output = join('dist', entry)
  const target =
    relative(dirname(output), join('dist/internal', entry))
      .split(sep)
      .join('/') + '.js'
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(
    output + '.js',
    named.has(entry)
      ? `module.exports = require('${target}')\n`
      : `module.exports = require('${target}').default\n`
  )
  writeFileSync(
    output + '.d.ts',
    named.has(entry)
      ? `export * from '${target}'\n`
      : `import value from '${target}'\nexport = value\n`
  )
}
writeFileSync('dist/src/types.js', "'use strict'\n")
writeFileSync(
  'dist/src/types.d.ts',
  `
export type { DiscoveryOptions, LocalNode, PeerNode } from '../internal/src/components/discovery.js'
export type { Advertisement, Callback } from '../internal/src/components/component.js'
export type { ActorOptions } from '../internal/src/components/actor.js'
export type { BridgeSocket } from '../internal/src/components/sockend.js'
export type { Message } from '../internal/src/components/messages.js'
export type { Handler } from '../internal/src/components/responder.js'
export type { DrainOptions } from '../internal/src/drain.js'
`
)
writeFileSync('dist/package.json', JSON.stringify(manifest, null, 2) + '\n')
