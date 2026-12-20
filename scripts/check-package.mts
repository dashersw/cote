import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

// Install the actual tarball outside this checkout. Consumers must not resolve
// the project's devDependencies, generated test files or unpublished sources.
const cwd = mkdtempSync(join(tmpdir(), 'cote-consumer-'))
const npm = process.env.npm_execpath!
const node = process.execPath
const run = (...args: string[]) =>
  execFileSync(node, args, { cwd, stdio: 'inherit', timeout: 90000 })

try {
  execFileSync(node, [
    npm,
    'pack',
    '--ignore-scripts',
    '--silent',
    '--pack-destination',
    cwd,
  ])
  const archive = readdirSync(cwd).find(f => f.endsWith('.tgz'))!
  cpSync('test/consumer', cwd, { recursive: true })
  writeFileSync(join(cwd, 'package.json'), '{"private":true}')
  run(
    npm,
    'install',
    '--no-fund',
    '--no-audit',
    '--ignore-scripts',
    './' + archive
  )

  const files = [
    'legacy.cts',
    'common.cjs',
    'module.mjs',
    'service.cts',
    'typed.mts',
  ].map(f => join(cwd, f))
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    declaration: true,
    allowJs: true,
    checkJs: true,
    types: ['node'],
    rootDir: cwd,
    outDir: join(cwd, 'out'),
  }
  const host: ts.LanguageServiceHost = {
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => options,
    getCurrentDirectory: () => cwd,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptFileNames: () => files,
    getScriptVersion: () => '1',
    getScriptSnapshot(file) {
      const content = ts.sys.readFile(file)
      return content === undefined
        ? undefined
        : ts.ScriptSnapshot.fromString(content)
    },
  }
  const service = ts.createLanguageService(host)
  const program = service.getProgram()!
  function checkDiagnostics(program: ts.Program) {
    const diagnostics = ts.getPreEmitDiagnostics(program)
    assert.equal(
      diagnostics.length,
      0,
      ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: f => f,
        getCurrentDirectory: () => cwd,
        getNewLine: () => '\n',
      })
    )
  }
  checkDiagnostics(program)

  function expectSuggestions(
    file: string,
    prefix: string,
    ...expected: string[]
  ) {
    const source = readFileSync(join(cwd, file), 'utf8')
    const offset = source.indexOf(prefix)
    assert.notEqual(offset, -1, prefix)
    const completions = service.getCompletionsAtPosition(
      join(cwd, file),
      offset + prefix.length,
      {}
    )
    const names = completions?.entries.map(e => e.name) ?? []
    for (const name of expected)
      assert.ok(names.includes(name), file + ' ' + prefix + ' missing ' + name)
  }
  for (const file of ['common.cjs', 'module.mjs', 'service.cts', 'typed.mts']) {
    expectSuggestions(
      file,
      'cote.',
      'Requester',
      'Responder',
      'Sockend',
      'sockend',
      'publish',
      'subscribe',
      'unsubscribe',
      'create',
      'drain',
      'send',
      'off',
      'on'
    )
  }
  expectSuggestions('service.cts', "actor.publish('", 'paid')
  expectSuggestions('service.cts', 'client.', 'send', 'on', 'off', 'close')
  expectSuggestions('service.cts', "client.send('", 'sum', 'ping')
  expectSuggestions('service.cts', "worker.send('sum', {", 'a', 'b')
  expectSuggestions('service.cts', "pending.send({ type: '", 'sum', 'ping')
  expectSuggestions('service.cts', 'result.', 'total')
  expectSuggestions('service.cts', 'socket.data.', 'userId')
  expectSuggestions('service.cts', "socket.emit('", 'pong')
  assert.equal(program.emit(undefined, ts.sys.writeFile).emitSkipped, false)
  service.dispose()
  // Check the declarations that downstream libraries expose to their users.
  checkDiagnostics(
    ts.createProgram(
      ['service.d.cts', 'typed.d.mts', 'legacy.d.cts'].map(file =>
        join(cwd, 'out', file)
      ),
      { ...options, noEmit: true }
    )
  )
  for (const file of [
    'common.cjs',
    'module.mjs',
    'out/service.cjs',
    'out/legacy.cjs',
    'out/typed.mjs',
  ])
    run(file)
  console.log(
    'Passed packed JS and TS consumers, CommonJS, ESM and editor completions.'
  )
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
