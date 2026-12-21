import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// Runtime entry points shared by the 1.3.0 and 2.0.1 npm tarballs.
const paths = [
  'lib/log-suppress',
  'src/index',
  'src/id',
  'src/drain',
  'src/options-builder',
  'src/monitoring-tool/index',
  ...[
    'actor',
    'component',
    'configurable',
    'discovery',
    'drain-protocol',
    'messages',
    'monitor',
    'monitorable',
    'pending-balanced-requester',
    'publisher',
    'requester',
    'responder',
    'sockend',
    'subscriber',
    'time-balanced-requester',
  ].map(name => 'src/components/' + name),
]
for (const path of paths) {
  const specifier = 'cote/' + path
  const value = require(specifier + '.js')
  assert.equal(require(specifier), value, specifier)
  assert.equal((await import(specifier + '.js')).default, value, specifier)
}
const cote = require('cote')
assert.equal((await import('cote')).default, cote)
for (const path of ['cote/', 'cote/src', 'cote/src/'])
  assert.equal(require(path), cote, path)
for (const path of ['cote/src/monitoring-tool', 'cote/src/monitoring-tool/'])
  assert.equal(require(path), cote.MonitoringTool, path)
assert.equal(require('cote/package'), require('cote/package.json'))
