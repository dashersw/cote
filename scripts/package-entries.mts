import { cpSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { dirname, relative, join, sep } from 'node:path'

cpSync('src/monitoring-tool/frontend', 'dist/src/monitoring-tool/frontend', {
  recursive: true,
})

// Older consumers require the value itself, including on deep imports.
// Keep these entry points separate from the compiler's internal modules.
for (const path of [
  'index',
  'options-builder',
  'drain',
  'id',
  'monitoring-tool/index',
  ...readdirSync('src/components')
    .filter(name => name.endsWith('.ts'))
    .map(name => 'components/' + name.slice(0, -3)),
  '../lib/log-suppress',
]) {
  const entry = join('dist/compat/src', path)
  const target =
    relative(dirname(entry), join('dist/src', path)).split(sep).join('/') +
    '.js'
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(
    entry + '.js',
    `module.exports = require('${target}').default\n`
  )
  writeFileSync(
    entry + '.d.ts',
    `import value from '${target}'\nexport = value\n`
  )
}
