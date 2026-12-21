import test from 'ava'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { Recorder, type Report } from '../src/monitoring-tool/telemetry'
const frontend = (name: string) =>
  readFileSync('src/monitoring-tool/frontend/' + name, 'utf8')
const helpers = {
  activityRoute: () => '',
  escape: String,
  icon: () => '',
  anchor: (_: string, label: string) => label,
  href: () => '',
  changed: () => '',
  serviceLink: String,
  nameFor: String,
  services: [],
}
function render(report: Report, search = '?trace=t') {
  const pane = { querySelector: () => null, innerHTML: '' }
  runInNewContext(
    frontend('insights.js') + '; insights.ingest(report); insights.render()',
    {
      ...helpers,
      report,
      mode: 'traces',
      document: { addEventListener: () => {} },
      location: { search },
      URLSearchParams,
      stream: [],
      liveReport: () => report,
      $: () => pane,
    }
  )
  return pane.innerHTML
}
const first = {
  operation: 'charge',
  traceId: 't',
  spanId: 's',
  peer: 'A',
  requestId: 'one',
  time: 1,
  kind: 'request',
} as const
test('regression omitted replies do not leave a phantom pending request', t => {
  const recorder = new Recorder(false, true)
  recorder.record(first)
  for (let i = 0; i < 99; i++)
    recorder.record({ kind: 'event', time: 1, operation: 'x' })
  recorder.record({ ...first, kind: 'reply', time: 2, ms: 1 })
  const report = recorder.snapshot('source', [])
  t.is(report.dropped, 1)
  t.true(render(report).includes('Outcome unavailable'))
})
test('regression retry shows current destination and total elapsed time', t => {
  const recorder = new Recorder(false, true)
  recorder.record(first)
  recorder.record({ ...first, kind: 'retry', time: 3, ms: 2 })
  const second = { ...first, peer: 'B', time: 4, requestId: 'two' }
  recorder.record(second)
  const report = recorder.snapshot('source', [])
  const html = render(report)
  t.true(html.includes('source → B'))
  t.true(html.includes('Pending'))
  recorder.record({ ...second, kind: 'reply', time: 10, ms: 6 })
  const done = recorder.snapshot('source', [])
  done.rows.unshift(...report.rows)
  t.true(render(done).includes('Completed · 9 ms'))
})
test('regression component details select the right gateway in a shared process', t => {
  const html = frontend('index.html')
  const script = html.slice(
    html.indexOf('function webSummary('),
    html.indexOf('function messageTypes(')
  )
  const members = ['first', 'second'].map(id => ({ id, role: 'sockend' }))
  const node = { ...members[1], processGroup: { members } }
  const result = runInNewContext(script + ';webSummary(node)', {
    ...helpers,
    node,
    processOpen: false,
    liveReport: (id: string) => ({
      web: [{ namespace: id, count: 0, clients: [] }],
    }),
  })
  t.true(result.includes('second'))
  t.false(result.includes('first'))
})
test('regression pending snapshot stays bounded while counters remain exact', t => {
  const recorder = new Recorder(false)
  for (let i = 0; i < 101; i++)
    recorder.record({ ...first, requestId: String(i) })
  const report = recorder.snapshot('source', [])
  t.is(report.pendingIds?.length, 100)
  t.is(report.peers.A.pending, 101)
})
test('regression queued timeout after a retry has no assigned responder', t => {
  const recorder = new Recorder(false, true)
  recorder.record({ ...first, responderSubset: 'eu' })
  recorder.record({ ...first, kind: 'retry', time: 2 })
  recorder.record({
    kind: 'timeout',
    traceId: 't',
    spanId: 's',
    operation: 'charge',
    time: 9,
  })
  const html = render(recorder.snapshot('source', []))
  t.true(html.includes('Timed out · 8 ms'))
  t.true(html.includes('Unassigned'))
  t.false(html.includes('source → A'))
  t.false(html.includes('Responder subset'))
  t.false(html.includes('Request ID'))
})

test('unassigned timeout duration includes queue time without an earlier request row', t => {
  const recorder = new Recorder(false, true)
  recorder.record({
    kind: 'timeout',
    traceId: 't',
    spanId: 's',
    operation: 'charge',
    time: 150,
    ms: 120,
  })
  const report = recorder.snapshot('source', [])
  t.true(render(report, '').includes('charge'))
  t.true(render(report, '?trace=t&view=map').includes('<time>+120 ms</time>'))
  const html = render(report)
  t.true(html.includes('Timed out · 120 ms'))
  t.true(html.includes('00:00:00.030 UTC'))
  t.true(html.includes('left:0%;width:100%'))
  t.true(html.includes('Unassigned'))
})

test('audit regression paused traces survive reconnect history until resumed', t => {
  const pane = { querySelector: () => null, innerHTML: '' }
  const state = {
    ...helpers,
    mode: 'traces',
    paused: false,
    document: { addEventListener: () => {} },
    location: { search: '' },
    URLSearchParams,
    $: () => pane,
  }
  const replay = runInNewContext(
    frontend('insights.js') +
      `
    const handlers = {}
    insights.attach({ on(name, fn) { handlers[name] = fn } })
    row => {
      handlers.history({ points: [], rows: [row] })
      insights.render()
    }`,
    state
  )
  replay(first)
  t.true(pane.innerHTML.includes('charge'))
  state.paused = true
  const next = { ...first, operation: 'refund' }
  replay(next)
  t.true(pane.innerHTML.includes('charge'))
  t.false(pane.innerHTML.includes('refund'))
  state.paused = false
  replay(next)
  t.true(pane.innerHTML.includes('refund'))
})
