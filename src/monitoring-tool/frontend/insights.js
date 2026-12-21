// Loaded before the dashboard. These views share the live topology and router.
const insights = (() => {
  let points = [],
    rows = []
  const states = new Map(),
    transitions = [],
    clients = new Map()
  const bad = new Set(['error', 'timeout', 'retry'])
  const params = () => new URLSearchParams(location.search)
  const time = t => new Date(t).toISOString().slice(11, 23)
  const short = id => String(id).slice(0, 8)
  const table = (headers, body, empty = 'Waiting for traffic…') =>
    `<table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${headers.length}">${empty}</td></tr>`}</tbody></table>`
  const traceLink = id =>
    id ? anchor(href('traces', { trace: id }), short(id)) : '—'
  const badge = kind =>
    `<span class="kind ${escape(kind)}">${escape(kind)}</span>`
  const ms = value => (value == null ? '—' : Math.round(value) + ' ms')
  const rowTable = items =>
    table(
      ['Time · UTC', 'Status', 'Operation', 'Route', 'Duration', 'Trace'],
      items
        .slice()
        .reverse()
        .slice(0, 200)
        .map(
          r =>
            `<tr><td>${time(r.time)}</td><td>${badge(r.kind)}</td><td>${escape(r.operation)}</td><td>${activityRoute(r, [])}</td><td>${ms(r.ms)}</td><td>${traceLink(r.traceId)}</td></tr>`
        )
        .join(''),
      'No matching activity in retained history.'
    )
  function ingest(report) {
    for (const row of report.rows) {
      const entry = { ...row, source: report.id }
      delete entry.payload
      rows.push(entry)
    }
    if (rows.length > 6000) rows.splice(0, rows.length - 6000)
    if (report.draining) transition(report.id, 'Draining')
    if (report.web) {
      const connected = new Set()
      for (const w of report.web)
        for (const id of w.clients) {
          const key = report.id + '/' + id
          connected.add(key)
          const c = clients.get(key) || {
            key,
            id,
            source: report.id,
            namespace: w.namespace,
            first: Date.now(),
          }
          c.last = Date.now()
          c.live = true
          clients.set(key, c)
        }
      for (const c of clients.values())
        if (c.source === report.id && !connected.has(c.key)) c.live = false
    }
  }
  function transition(id, state) {
    const old = states.get(id)
    if (old?.state === state) return
    const entry = {
      id,
      name: services.find(s => s.id === id)?.name || old?.name || id,
      state,
      time: Date.now(),
    }
    states.set(id, entry)
    transitions.unshift(entry)
    if (transitions.length > 500) transitions.pop()
  }
  function updateStates() {
    const present = new Set()
    for (const n of services) {
      present.add(n.id)
      const last = states.get(n.id)
      const live = liveReport(n.id)
      const state = live?.draining
        ? 'Draining'
        : !connected
          ? 'Reconnecting'
          : live
            ? 'Connected'
            : !last || last.state === 'Discovered'
              ? 'Discovered'
              : 'Reconnecting'
      transition(n.id, state)
    }
    for (const [id, entry] of states)
      if (!present.has(id)) {
        if (entry.state === 'Disconnected' && Date.now() - entry.time > 300000)
          states.delete(id)
        else transition(id, 'Disconnected')
      }
    for (const [key, c] of clients)
      if (Date.now() - c.last > 300000) clients.delete(key)
  }
  let chaos
  function recovery() {
    if (!chaos) return ''
    const { incident, lastRecovery, served } = chaos
    const state = incident
      ? escape(incident.worker) +
        ' · ' +
        escape(incident.phase) +
        ' · ' +
        served +
        ' checkouts on the surviving replica'
      : lastRecovery
        ? 'Replacement serving traffic'
        : 'Waiting for first outage'
    const counters = [
      ['Recoveries', chaos.cycles],
      ['Completed', chaos.completed],
      ['Failed checkouts', chaos.failed],
      ['Routing mismatches', chaos.mismatch],
      ['Injected delays', chaos.dropped],
      ['Lookup retries', chaos.retry],
    ]
    return `<section class="chaos"><div class="row"><strong>Chaos demo · Since startup</strong><span class="${incident ? 'warning' : 'healthy'}">${state}</span></div>
    <dl>${counters.map(([label, value]) => `<div><dt>${label}</dt><dd>${Number(value)}</dd></div>`).join('')}</dl>
    ${lastRecovery ? `<small>Last recovery · ${escape(lastRecovery.worker)} · PID ${Number(lastRecovery.pid)} → ${Number(lastRecovery.replacement)} · ${Number(lastRecovery.served)} checkouts completed during outage · first verified pick after ${(lastRecovery.elapsed / 1000).toFixed(1)} s</small>` : ''}</section>`
  }
  const palette = ['var(--lime)', 'var(--gold)', '#e49ac0']
  const clock = t => time(t).slice(0, 8)
  const number = v => (v == null ? '—' : v.toLocaleString('en-US'))
  function chart(title, samples, lines) {
    const hidden = new Set(
      (params().get('hide') || '').split(',').filter(Boolean)
    )
    const visible = lines.filter(([key]) => !hidden.has(key))
    const peak = Math.max(
      1,
      ...samples.flatMap(p => visible.map(([k]) => p[k] ?? 0))
    )
    const legend = lines
      .map(([key, label], i) => {
        const next = new Set(hidden)
        if (!next.delete(key)) next.add(key)
        const url = changed({ hide: [...next].join(',') })
        return `<button data-series="${key}" aria-pressed="${!hidden.has(key)}" data-url="${escape(url)}" style="--ink:${palette[i]}">${label} <b data-value="${key}">${number(samples.at(-1)[key])}</b></button>`
      })
      .join('')
    const paths = lines
      .map(([key], j) => {
        if (hidden.has(key)) return ''
        const d = samples
          .map((p, i) => {
            if (p[key] == null) return ''
            const x = (1000 * i) / Math.max(1, samples.length - 1)
            const y = 100 - (100 * p[key]) / peak
            return samples[i - 1]?.[key] == null
              ? `M${x} ${y}h0.1`
              : `L${x} ${y}`
          })
          .join(' ')
        return `<path d="${d}" stroke="${palette[j]}" vector-effect="non-scaling-stroke" />`
      })
      .join('')
    return `<article><h3>${title}</h3><div class="keys">${legend}</div>
    <div class="plot" tabindex="0" aria-label="${title}. Arrow keys inspect samples. Drag to zoom.">
      <small>${number(peak)}</small><small>0</small>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" fill="none" stroke-width="2" stroke-linecap="round">${paths}</svg>
      ${visible.length ? '' : '<em>All lines hidden · Select a label to show it</em>'}<i></i><output></output>
    </div><div class="ticks">${[0, 0.5, 1]
      .map(f => clock(samples[Math.round(f * (samples.length - 1))].time))
      .map(t => `<span>${t}</span>`)
      .join('')}</div></article>`
  }

  function sampled(points, rows, earliest) {
    const buckets = points.map(p => ({
      time: p.time,
      requests: 0,
      replies: 0,
      events: 0,
      errors: 0,
      timeouts: 0,
      retries: 0,
      latencies: [],
    }))
    for (const row of rows) {
      let lo = 0,
        hi = points.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (points[mid].time < row.time) lo = mid + 1
        else hi = mid
      }
      const b = buckets[lo]
      if (!b || b.time - row.time >= 1000) continue
      const key = {
        request: 'requests',
        reply: 'replies',
        event: 'events',
        error: 'errors',
        timeout: 'timeouts',
        retry: 'retries',
      }[row.kind]
      if (key) b[key]++
      if (row.kind === 'reply' && row.ms != null) b.latencies.push(row.ms)
    }
    for (const b of buckets) {
      if (b.time < earliest) {
        for (const key of Object.keys(b)) if (key !== 'time') delete b[key]
        continue
      }
      const sorted = b.latencies.sort((a, b) => a - b)
      for (const pct of [50, 95, 99])
        b['p' + pct] = sorted[Math.ceil((sorted.length * pct) / 100) - 1]
    }
    return buckets
  }

  function originalRange() {
    const q = params()
    const until = Number(q.get('origin'))
    return {
      seconds: q.get('base') || 60,
      until: until >= points[0]?.time ? until : null,
      base: null,
      origin: null,
    }
  }
  document.addEventListener(
    'keydown',
    e => {
      if (mode === 'metrics' && e.key === 'Escape' && params().has('base')) {
        e.stopPropagation()
        change(originalRange())
      }
    },
    true
  )
  function metrics() {
    const pane = $('metrics')
    if (!points.length) {
      pane.innerHTML = '<p>Waiting for the first sample…</p>'
      return
    }
    if (pane.dataset.scrubbing) return
    const q = params()
    const grouped = q.get('layout') === 'grouped'
    const size = Math.max(
      2,
      Math.min(300, Math.round(Number(q.get('seconds')) || 60))
    )
    const end = Number(q.get('until')) || points.at(-1).time
    const stop = points.findLastIndex(p => p.time <= end) + 1
    const windowPoints = points.slice(Math.max(0, stop - size), stop)
    if (!windowPoints.length) {
      pane.innerHTML = `<p>Window expired · ${anchor(changed(originalRange()), 'Return to live')}</p>`
      return
    }
    const first = windowPoints[0].time,
      last = windowPoints.at(-1).time
    const service = q.get('service'),
      op = q.get('operation')
    const scoped = service || op
    const filter = (key, label, options) =>
      `<select aria-label="${label}" data-filter="${key}"><option value="">All ${label}</option>${[
        ...new Set([...options, q.get(key)]),
      ]
        .filter(Boolean)
        .map(
          v =>
            `<option value="${escape(v)}" ${q.get(key) === v ? 'selected' : ''}>${escape(key === 'service' ? nameFor(v) : v)}</option>`
        )
        .join('')}</select>`
    const nav = (label, values, disabled = false, active = false) =>
      `<button data-url="${escape(changed(values))}" ${disabled ? 'disabled' : ''} aria-pressed="${active}">${label}</button>`
    const step = Math.max(1, Math.floor(size / 2))
    const later = stop + step
    const toolbar = `<div class="toolbar">
    ${filter(
      'service',
      'services',
      services.map(n => n.id)
    )}
    ${filter(
      'operation',
      'operations',
      rows
        .map(r => r.operation)
        .filter(Boolean)
        .sort()
    )}
    ${nav('Separate', { layout: null }, false, !grouped)}
    ${nav('Grouped', { layout: 'grouped' }, false, grouped)}
    <span class="spacer"></span>
    ${[
      [15, '15s'],
      [60, '1m'],
      [180, '3m'],
      [300, '5m'],
    ]
      .map(([n, l]) =>
        nav(
          l,
          {
            seconds: n,
            base: null,
            origin: null,
            until: stop < n ? null : q.get('until'),
          },
          false,
          n === size
        )
      )
      .join('')}
    ${nav('← Earlier', { until: points[Math.max(size, stop - step) - 1]?.time }, stop <= size)}
    ${nav('Later →', { until: later >= points.length ? null : points[later - 1].time }, stop === points.length)}
    ${nav('Live', { until: null }, false, !q.has('until') && !paused && connected)}
    <div class="pan"><span></span><input type="range" aria-label="Pan time window"><span></span>
    ${nav('Reset zoom', originalRange(), !q.has('base'))}</div></div>`
    const controls = pane.querySelector('.toolbar')
    if (!controls) pane.innerHTML = toolbar + '<div class="readings"></div>'
    else {
      // Keep click targets in place across ticks, even while a select is open.
      const template = document.createElement('template')
      template.innerHTML = toolbar
      const next = template.content.firstElementChild
      const buttons = controls.querySelectorAll('button')
      next.querySelectorAll('button').forEach((button, i) => {
        const current = buttons[i]
        current.disabled = button.disabled
        current.dataset.url = button.dataset.url
        current.setAttribute(
          'aria-pressed',
          button.getAttribute('aria-pressed')
        )
      })
      for (const select of next.querySelectorAll('select')) {
        const current = controls.querySelector(
          `[data-filter="${select.dataset.filter}"]`
        )
        if (
          current !== document.activeElement &&
          current.innerHTML !== select.innerHTML
        )
          current.replaceWith(select)
        else current.value = q.get(select.dataset.filter) || ''
      }
    }
    const slider = pane.querySelector('.pan input')
    slider.min = Math.min(size, stop)
    slider.max = points.length
    slider.value = stop
    slider.disabled = slider.min === slider.max
    slider.style.setProperty(
      '--window',
      Math.min(100, (100 * size) / points.length) + '%'
    )
    const times = points.map(p => p.time)
    function preview() {
      const right = Number(slider.value)
      const range =
        clock(times[Math.max(0, right - size)]) +
        ' – ' +
        clock(times[right - 1])
      slider.previousElementSibling.textContent = range + ' UTC'
      slider.nextElementSibling.textContent = Math.min(size, right) + 's'
      slider.setAttribute('aria-valuetext', range + ' UTC')
    }
    preview()
    slider.oninput = () => {
      pane.dataset.scrubbing = 'true'
      preview()
    }
    slider.onpointerdown = () => {
      pane.dataset.scrubbing = 'true'
    }
    slider.onpointerup =
      slider.onpointercancel =
      slider.onblur =
        () => delete pane.dataset.scrubbing
    slider.onchange = () => {
      delete pane.dataset.scrubbing
      change({ until: times[Number(slider.value) - 1] })
    }
    pane.onchange = e => {
      if (e.target.dataset.filter)
        change({ [e.target.dataset.filter]: e.target.value })
    }
    pane.onclick = e => {
      const button = e.target.closest('button[data-url]')
      if (button) navigate(button.dataset.url)
    }
    const body = pane.querySelector('.readings')
    if (body.dataset.inspect && body.dataset.query === location.search) return
    delete body.dataset.inspect
    body.dataset.query = location.search
    const relevant = rows.filter(
      r =>
        r.time > first - 1000 &&
        r.time <= last &&
        (!op || op === r.operation) &&
        (!service || [r.source, r.peer, r.publisher].includes(service))
    )
    const samples = scoped
      ? sampled(
          windowPoints,
          relevant,
          rows.reduce((t, r) => Math.min(t, r.time), Infinity)
        )
      : windowPoints
    const data = samples.map((p, i) => ({ ...p, ...windowPoints[i].mesh }))
    const latest = windowPoints.at(-1).mesh
    const mesh = latest
      ? `<div class="summary">${[
          ['Components', latest.components],
          ['Processes', latest.processes],
          ['Hosts', latest.hosts],
          ['Connections', latest.connections],
          [
            'Discovery sightings',
            number(latest.sightings) + ' / ' + number(latest.possible),
          ],
          ['Reporting', latest.reporters + ' / ' + latest.components],
        ]
          .map(([k, v]) => `<div>${k}<strong>${v}</strong></div>`)
          .join('')}</div>`
      : ''
    const spans = relevant
      .filter(r => r.traceId && r.spanId && r.kind !== 'request')
      .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0) || b.time - a.time)
      .slice(0, 20)
    const details = table(
      ['Time · UTC', 'Span', 'Status', 'Route', 'Duration', 'Trace'],
      spans
        .map(
          r =>
            `<tr><td>${time(r.time)}</td><td>${anchor(href('traces', { trace: r.traceId, span: r.spanId }), r.operation)}</td><td>${badge(r.kind)}</td><td>${activityRoute(r, [])}</td><td>${ms(r.ms)}</td><td>${traceLink(r.traceId)}</td></tr>`
        )
        .join(''),
      'No matching spans in retained activity.'
    )
    const charts = [
      [
        'Throughput · /s',
        [
          ['requests', 'Requests'],
          ['replies', 'Replies'],
          ['events', 'Published'],
        ],
      ],
      [
        'Reply latency · ms',
        [
          ['p50', 'P50'],
          ['p95', 'P95'],
          ['p99', 'P99'],
        ],
      ],
      [
        'Failures & retries · /s',
        [
          ['errors', 'Errors'],
          ['timeouts', 'Timeouts'],
          ['retries', 'Retries'],
        ],
      ],
      ...(scoped ? [] : [['Backlog', [['pending', 'Pending']]]]),
    ]
    const traffic = grouped
      ? charts
      : charts.flatMap(([title, lines]) =>
          lines.map(line => [
            title.startsWith('Reply')
              ? 'Latency · ' + line[1] + ' (ms)'
              : line[1] + (line[0] === 'pending' ? '' : ' /s'),
            [line],
          ])
        )
    const focused = body.contains(document.activeElement)
      ? document.activeElement.dataset.series
      : null
    body.innerHTML = `<p>${!connected ? 'Disconnected · ' : paused ? 'Paused · ' : ''}${clock(first)} – ${clock(last)} UTC · ${windowPoints.length}s shown of ${points.length}s retained${points.length <= size && stop === points.length ? ' · All available history shown' : ''} · Drag across a chart to zoom · Hover to compare</p>
    <h2>Network mesh <small>All services · 5s snapshots</small></h2>${mesh}
    <div class="charts">${chart('Mesh size', data, [
      ['components', 'Components'],
      ['connections', 'Connections'],
      ['processes', 'Processes'],
    ])}
    ${chart('Discovery · directed pairs', data, [
      ['possible', 'N × (N − 1)'],
      ['sightings', 'Observed'],
    ])}</div>
    <h2>Traffic <small>${scoped ? 'Sampled activity only · missing records may undercount traffic' : 'All services · 1s samples'}</small></h2>
    <div class="charts">${traffic.map(([title, lines]) => chart(title, data, lines)).join('')}</div>
    <p>${windowPoints.reduce((n, p) => n + p.dropped, 0)} activity rows omitted from latency and retry samples · ${rows.length} retained activity rows</p>
    <h2>Spans <small>Up to 20 retained results · longest first</small></h2>${details}${recovery()}`
    if (focused)
      body
        .querySelector('[data-series="' + focused + '"]')
        ?.focus({ preventScroll: true })
    bindPlots(body, data)
  }

  function bindPlots(body, data) {
    let start = null,
      index = data.length - 1
    const plots = body.querySelectorAll('.plot')
    const x = i => (100 * i) / Math.max(1, data.length - 1)
    function inspect(i) {
      index = Math.max(0, Math.min(data.length - 1, i))
      body.dataset.inspect = 'true'
      for (const plot of plots) {
        plot.style.setProperty('--cursor', x(index) + '%')
        plot.style.setProperty(
          '--left',
          x(Math.min(index, start ?? index)) + '%'
        )
        plot.style.setProperty(
          '--width',
          Math.abs(x(index) - x(start ?? index)) + '%'
        )
        plot.querySelector('output').textContent = clock(data[index].time)
      }
      for (const b of body.querySelectorAll('[data-value]'))
        b.textContent = number(data[index][b.dataset.value])
    }
    function reset() {
      start = null
      inspect(data.length - 1)
      delete body.dataset.inspect
    }
    for (const plot of plots) {
      const at = e =>
        Math.round(
          ((e.clientX - plot.getBoundingClientRect().left) / plot.clientWidth) *
            (data.length - 1)
        )
      plot.onpointermove = e => inspect(at(e))
      plot.onpointerdown = e => {
        if (e.button !== 0) return
        plot.setPointerCapture(e.pointerId)
        inspect(at(e))
        start = index
      }
      plot.onpointerup = e => {
        if (start === null) return
        inspect(at(e))
        const seconds = Math.abs(index - start) + 1,
          until = data[Math.max(index, start)].time
        reset()
        if (seconds > 1) {
          const q = params()
          change({
            seconds,
            until,
            base: q.get('base') || q.get('seconds') || 60,
            origin: q.get('origin') || q.get('until') || 'live',
          })
        }
      }
      plot.onpointerleave = () => {
        if (start === null) reset()
      }
      plot.onpointercancel = plot.onblur = reset
      plot.onkeydown = e => {
        if (e.key === 'Escape') reset()
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault()
          inspect(index + (e.key === 'ArrowLeft' ? -1 : 1))
        }
      }
    }
  }
  function chronological(items, spans) {
    const depth = span => {
      let level = 0
      while (span?.parentId && level < 32) {
        level++
        span = spans.get(span.parentId)
      }
      return level
    }
    // Finish earlier calls before starting a sibling at the same timestamp.
    // For zero-duration calls keep the request before its own reply.
    const order = r => {
      if (r.kind === 'request') return depth(r)
      if (r.kind === 'event' || r.kind === 'received') {
        // A publication inside an RPC handler precedes that handler's reply.
        let parent = spans.get(r.parentId)
        for (let i = 0; parent && i < 32; i++) {
          if (parent.kind !== 'event' && parent.kind !== 'received') {
            const phase = parent.start < r.time ? -1 : 100
            return phase - 2 * depth(parent) - 1 + depth(r) / 64
          }
          parent = spans.get(parent.parentId)
        }
        return 40 + depth(r)
      }
      const phase = spans.get(r.spanId)?.start < r.time ? -1 : 100
      return phase - 2 * depth(spans.get(r.spanId) || r)
    }
    const sorted = items
      .slice()
      .sort((a, b) => a.time - b.time || order(a) - order(b))
    return sorted
  }
  function sequence(items, selected, startTime) {
    // Components in the same process share a lane. IDs distinguish replicas.
    const lanes = new Map()
    const lane = id => {
      const node = services.find(n => n.id === id)
      const key = node?.process?.id || id
      if (!lanes.has(key))
        lanes.set(key, {
          index: lanes.size,
          name: node?.name || insights.lastName(id) || 'Unknown',
          key,
        })
      return lanes.get(key)
    }
    const rows = items
      .map(r => {
        const from = lane(r.publisher || r.source)
        const to = r.publisher ? lane(r.source) : r.peer ? lane(r.peer) : from
        const returning = r.kind === 'reply'
        const failure = bad.has(r.kind)
        const local = r.kind === 'event' || failure || from === to
        const start = returning ? to.index : from.index
        const end = returning ? from.index : to.index
        const direction = local ? 'local' : start < end ? 'right' : 'left'
        const label =
          r.kind === 'event'
            ? 'Published'
            : r.kind === 'reply'
              ? ms(r.ms)
              : r.kind
        const link = changed({ span: r.spanId, panel: null })
        const description = local
          ? from.name + ' · ' + label
          : (returning ? to.name : from.name) +
            ' → ' +
            (returning ? from.name : to.name)
        return `<a data-route href="${escape(link)}" aria-current="${selected.spanId === r.spanId}" data-kind="${escape(r.kind)}" title="${escape(description)}" style="--at:${local ? from.index : Math.min(start, end)};--distance:${Math.abs(end - start)}">
          <time>+${ms(r.time - startTime)}</time><span class="operation">${escape(r.operation)}</span>
          <span class="lanes"><span class="flight" data-direction="${direction}"><em>${escape(label)}</em></span></span></a>`
      })
      .join('')
    const heads = [...lanes.values()]
      .map(
        l =>
          `<span title="${escape(l.key)}">${escape(l.name)}<small>${escape(short(l.key))}</small></span>`
      )
      .join('')
    return `<div class="sequence"><div style="--count:${lanes.size}"><div class="head"><span>Offset</span><span>Operation</span><div>${heads}</div></div>${rows}</div></div>`
  }
  let inspected = []
  function traces() {
    const id = params().get('trace')
    if (!id) {
      inspected = []
      const roots = new Map()
      for (const r of rows)
        if (
          r.traceId &&
          !r.parentId &&
          (r.kind === 'request' || r.kind === 'event' ||
            (r.kind === 'timeout' && !r.peer && !roots.has(r.traceId)))
        )
          roots.set(r.traceId, r)
      return (
        '<p>Select a request or publication to follow its trace.</p>' +
        table(
          ['Time · UTC', 'Trace', 'Operation', 'Source', 'Destination'],
          [...roots.values()]
            .reverse()
            .slice(0, 100)
            .map(
              r =>
                `<tr><td>${time(r.time)}</td><td>${traceLink(r.traceId)}</td><td>${escape(r.operation)}</td><td>${serviceLink(r.source)}</td><td>${r.kind === 'event' ? 'Publish' : r.peer ? serviceLink(r.peer) : 'Unassigned'}</td></tr>`
            )
            .join('')
        )
      )
    }
    // Keep an open trace readable when the rolling activity window advances.
    const current = rows.filter(r => r.traceId === id)
    if (inspected[0]?.traceId !== id || current.length >= inspected.length)
      inspected = current.sort((a, b) => a.time - b.time)
    const items = inspected
    const spans = new Map()
    let start = items[0]?.time
    for (const r of items) {
      if (!r.spanId) continue
      // Preserve the clock across attempts. Only the latest row owns the
      // route, since a queued retry can time out without a replacement.
      const previous = spans.get(r.spanId)
      const span = { ...r, start: previous?.start ?? r.time }
      if (r.kind === 'timeout' && !r.peer) {
        // Older monitors may only have the first attempt's timestamp.
        if (r.ms != null) span.start = r.time - r.ms
        else if (previous) span.ms = r.time - previous.start
      } else if (r.ms != null && r.requestId && previous) {
        span.ms = r.time - previous.start
      }
      start = Math.min(start, span.start)
      spans.set(r.spanId, span)
    }
    if (!spans.size)
      return `<p>${anchor('/traces', 'All traces')} / Trace unavailable or expired.</p>`
    const children = new Map()
    for (const span of spans.values()) {
      const key = spans.has(span.parentId) ? span.parentId : null
      if (!children.has(key)) children.set(key, [])
      children.get(key).push(span)
    }
    const root = children.get(null)?.[0] || spans.values().next().value
    const selected = spans.get(params().get('span')) || root
    const length = Math.max(1, items.at(-1).time - start)
    const result = s =>
      ({
        event: 'Published',
        received: 'Received',
        reply: 'Completed',
        request: liveReport(s.source)?.pendingIds?.includes(s.requestId)
          ? 'Pending'
          : 'Outcome unavailable',
        timeout: 'Timed out',
        error: 'Failed',
        retry: 'Retried',
      })[s.kind] || s.kind
    const tone = s =>
      bad.has(s.kind) ? 'failure' : s.kind === 'request' ? 'waiting' : 'success'
    const ordered = chronological(items, spans)
    const isEvent = s => s.kind === 'event' || s.kind === 'received'
    const destination = s => (isEvent(s) ? s.source : s.peer)
    const duration = s => (isEvent(s) ? '+' + ms(s.start - start) : ms(s.ms))
    const folded = new Set(params().get('folded')?.split(','))
    // Reveal a span selected through a deep link or the inspector.
    const ancestors = new Set()
    for (
      let p = selected.parentId;
      spans.has(p) && !ancestors.has(p);
      p = spans.get(p).parentId
    ) {
      ancestors.add(p)
      folded.delete(p)
    }
    const visited = new Set()
    const lines = []
    const stack = [
      { list: children.get(null) || [root], index: 0, branches: [] },
    ]
    while (stack.length) {
      const frame = stack.at(-1)
      if (frame.index === frame.list.length) {
        stack.pop()
        continue
      }
      const span = frame.list[frame.index++]
      if (visited.has(span)) continue
      visited.add(span)
      const more = frame.index < frame.list.length
      const guides = frame.branches
        .map((line, i) =>
          i === frame.branches.length - 1
            ? '<i class="' + (more ? 'branch' : 'end') + '"></i>'
            : line
              ? '<i class="stem"></i>'
              : '<i></i>'
        )
        .join('')
      const target =
        services.find(n => n.id === destination(span))?.name ||
        insights.lastName(destination(span)) ||
        (destination(span) ? 'Unknown' : 'Unassigned')
      const left = ((span.start - start) * 100) / length
      const width = ((span.time - span.start) * 100) / length
      const branch = children.has(span.spanId)
      const expanded = !folded.has(span.spanId)
      const next = new Set(folded)
      if (branch && expanded) next.add(span.spanId)
      else next.delete(span.spanId)
      const link = changed({ span: span.spanId, folded: [...next].join(',') })
      const disclosure = branch ? `aria-expanded="${expanded}"` : ''
      lines.push(`<a href="${escape(link)}" data-route class="span" ${disclosure} data-folded="${!!frame.hidden}" data-kind="${escape(span.kind)}" data-tone="${tone(span)}" aria-current="${span === selected}" title="${escape(span.operation)} · ${result(span)} · ${duration(span)}">
        <span class="call">${guides}<b>${icon(isEvent(span) ? (span.kind === 'event' ? 'pub-emitter' : 'sub-emitter') : bad.has(span.kind) ? 'alert' : 'traces', 15)}</b><span>${escape(span.operation)}<small>${escape(target)}</small></span></span>
        <span class="track"><i style="left:${Math.min(99, left)}%;width:${width}%"></i></span>
        <span class="elapsed">${duration(span)}</span></a>`)
      if (branch)
        stack.push({
          hidden: frame.hidden || !expanded,
          list: children.get(span.spanId),
          index: 0,
          branches: frame.branches.length
            ? [...frame.branches.slice(0, -1), more, false].slice(-12)
            : [false],
        })
    }
    const ticks = Array.from(
      { length: 5 },
      (_, i) => `<span>${ms((length * i) / 4)}</span>`
    ).join('')
    const failures = [...spans.values()].filter(s => bad.has(s.kind)).length
    const fields = [
      ...(selected.requestedSubset
        ? [['Requested subset', escape(selected.requestedSubset)]]
        : []),
      ...(selected.responderSubset
        ? [['Responder subset', escape(selected.responderSubset)]]
        : []),
      ['Span ID', escape(selected.spanId)],
      ...(selected.parentId
        ? [
            [
              'Parent span',
              anchor(changed({ span: selected.parentId }), selected.parentId),
            ],
          ]
        : []),
      ...(selected.requestId
        ? [['Request ID', escape(selected.requestId)]]
        : []),
      ['Trace ID', escape(id)],
    ]
    const events = items
      .filter(r => r.spanId === selected.spanId)
      .map(
        r =>
          `<li><time>+${ms(r.time - selected.start)}</time>${badge(r.kind)} ${r.kind === 'event' ? escape(r.operation) : ''}</li>`
      )
      .join('')
    const map = params().get('view') === 'map'
    const tab = (label, values, active) =>
      `<a data-route aria-current="${active}" href="${escape(changed(values))}">${label}</a>`
    const nested = children.get(selected.spanId) || []
    const route = (from, to) =>
      from && to
        ? anchor(
            href('connection', { from, to }),
            nameFor(from) + ' → ' + nameFor(to)
          )
        : 'Route unavailable'
    const receiving = selected.kind === 'received'
    const routes =
      selected.kind === 'event'
        ? nested
            .filter(
              s => s.kind === 'received' && s.publisher === selected.source
            )
            .map(s => route(selected.source, s.source))
            .join('') || 'No deliveries observed'
        : receiving
          ? route(selected.publisher, selected.source)
          : route(selected.source, selected.peer)
    const causes = []
    const seen = new Set([selected.spanId])
    let parent = spans.get(selected.parentId)
    while (parent && !seen.has(parent.spanId)) {
      seen.add(parent.spanId)
      const label =
        parent.kind === 'received' ? nameFor(parent.source) : parent.operation
      causes.unshift(anchor(changed({ span: parent.spanId }), label))
      parent = spans.get(parent.parentId)
    }
    const siblings =
      receiving && selected.parentId && selected.publisher
        ? (children.get(selected.parentId) || [])
            .filter(
              s =>
                s.kind === 'received' &&
                s.publisher === selected.publisher &&
                s.spanId !== selected.spanId
            )
            .map(s => anchor(changed({ span: s.spanId }), nameFor(s.source)))
        : []
    const path = `<div class="path"><strong>Route</strong><div>${routes}</div>
      ${causes.length ? '<span>Triggered by</span><div>' + causes.join(' › ') + '</div>' : ''}
      ${siblings.length ? '<span>Also received by</span><div>' + siblings.join('') + '</div>' : ''}</div>`
    const endpoint = (key, label, kind) => {
      const payloadSpan =
        receiving && kind === 'event' ? selected.parentId : selected.spanId
      const symbol = {
        request: 'req',
        reply: 'rep',
        event: 'pub-emitter',
        received: 'sub-emitter',
      }[kind]
      const node = services.find(n => n.id === key)
      const payload = stream.find(
        r =>
          r.traceId === id &&
          r.spanId === payloadSpan &&
          (!selected.requestId || r.requestId === selected.requestId) &&
          payloadSpan &&
          r.kind === kind
      )?.payload
      return `<article><h3>${icon(symbol, 15)} ${label}</h3>
        <div class="endpoint">${key ? serviceLink(key) : 'Unassigned'}</div>
        ${node ? `<div class="location">${escape(namespaceOf(node))} · ${escape(node.process?.name || 'Unknown process')}</div>` : ''}
        ${payload === undefined ? '' : `<pre>${escape(payload)}</pre>`}</article>`
    }
    const calls = nested
      .map(
        child => `<a data-route class="child" href="${escape(changed({ span: child.spanId }))}" data-tone="${tone(child)}">
      <span>${icon('traces', 15)}${escape(child.operation)}</span>
      <span>${escape(nameFor(destination(child)) || 'Unassigned')}</span>
      <span class="meter"><i style="width:${Math.min(100, (100 * (child.ms || 0)) / (selected.ms || length))}%"></i></span>
      <code>${duration(child)}</code></a>`
      )
      .join('')
    const endpoints =
      selected.kind === 'event'
        ? endpoint(selected.source, 'Publisher', 'event')
        : selected.kind === 'received'
          ? endpoint(selected.publisher, 'Publisher', 'event') +
            endpoint(selected.source, 'Subscriber', 'received')
          : endpoint(selected.source, 'Requester', 'request') +
            endpoint(selected.peer, 'Responder', 'reply')
    const overview = `${path}<div class="pair">${endpoints}</div>
      ${calls ? `<h3>Child spans <small>${nested.length}</small></h3>${calls}` : ''}
      <h3>Span events</h3><ol>${events}</ol>`
    const metadata = `<dl>${fields.map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join('')}</dl>`
    return `<div class="trace">
      <div class="summary">${anchor('/traces', 'Traces')} <span>/</span><h2>${escape(root.operation)}</h2><code>${escape(short(id))}</code><span class="spacer"></span>${icon('clock')} ${time(start)} UTC <b>${isEvent(root) ? 'Published' : ms(root.ms)}</b></div>
      <div class="rail"><div class="switch">${tab('Spans', { view: null }, !map)}${tab('Map', { view: 'map' }, map)}</div>
      ${spans.size} spans ${failures ? `<span class="warning">${failures} ${failures === 1 ? 'issue' : 'issues'}</span>` : ''}
      <span class="spacer"></span>${map ? '<span>Request → &nbsp; · &nbsp; Reply ⇠ &nbsp; · &nbsp; Amber · Published and received</span>' : '<label class="find">' + icon('search') + '<input type="search" placeholder="Find a span or service…" aria-label="Find a span" /></label>'}</div>
      <div class="split" data-view="${map ? 'map' : 'spans'}">
        <div class="browser">${map ? sequence(ordered, selected, start) : `<div class="waterfall"><div class="axis"><span>Span</span><span class="ticks">${ticks}</span></div>${lines.join('')}</div>`}</div>
        <div class="inspector" data-tone="${tone(selected)}">
          <div class="title">${icon('traces', 20)}<h2>${escape(selected.operation)}</h2><span class="status">${result(selected)}</span></div>
          <div class="timing">${icon('clock', 14)} ${isEvent(selected) ? '' : ms(selected.ms) + ' · '} +${ms(selected.start - start)} from start <span>·</span> ${time(selected.start)} UTC</div>
          <div class="panel">${overview}<h3>Metadata</h3>${metadata}</div>
        </div>
      </div>
      <div class="log"><h3>Trace activity <small>${ordered.length}</small></h3>
      ${table(['Offset', 'Type', 'Operation', 'Route', 'Duration'], ordered.map(r => `<tr><td>+${ms(r.time - start)}</td><td>${badge(r.kind)}</td><td>${anchor(changed({ span: r.spanId }), r.operation)}</td><td>${activityRoute(r, [])}</td><td>${ms(r.ms)}</td></tr>`).join(''))}</div>
    </div>`
  }
  function filterSpans(input) {
    const query = input.value.trim().toLowerCase()
    for (const row of $('traces').querySelectorAll('.span'))
      row.hidden = query
        ? !row.textContent.toLowerCase().includes(query)
        : row.dataset.folded === 'true'
  }
  function connection() {
    const from = params().get('from'),
      to = params().get('to')
    const source = services.find(n => n.id === from)
    const event = source?.role === 'pub-emitter'
    const selected = rows.filter(
      r => r.source === from && (event ? r.kind === 'event' : r.peer === to)
    )
    const stats = lastPools.get(from)?.get(to)
    const delivered = rows.filter(
      r => r.source === to && r.kind === 'received' && r.publisher === from
    )
    const overview = event
      ? `Publisher activity · ${delivered.length} confirmed deliveries to this subscriber in retained history`
      : `Rolling 10 seconds · ${stats?.requests || 0} requests · ${stats?.replies || 0} replies · ${stats?.pending || 0} pending · ${stats?.errors || 0} errors · ${stats?.timeouts || 0} timeouts · ${ms(stats?.replies ? stats.elapsed / stats.replies : null)} mean latency`
    return `<p>${anchor('/map/components', 'Components')}</p><h2>${serviceLink(from)} → ${serviceLink(to)}</h2><p>${overview}</p>${rowTable(selected)}${event ? '<h2>Confirmed deliveries</h2>' + rowTable(delivered) : ''}`
  }
  function web() {
    const key = params().get('client')
    const list = [...clients.values()].filter(c => !key || key === c.key)
    const body = list
      .map(c => {
        const live = c.live && !!liveReport(c.source)
        return `<tr><td>${anchor(href('clientsPage', { client: c.key }), 'Client ' + c.id)}</td><td>${serviceLink(c.source)}</td><td>${escape(c.namespace)}</td><td>${badge(live ? 'Connected' : 'Disconnected')}</td><td>${time(c.first)}</td><td>${time(c.last)}</td></tr>`
      })
      .join('')
    let html = `<p>${key ? anchor('/clients', 'All clients') : 'Anonymous namespace connections · Times are first and last observation in this tab.'}</p>${table(['Client', 'Gateway', 'Namespace', 'Status', 'First seen · UTC', 'Last seen · UTC'], body, 'No observed web clients.')}`
    if (key && list.length) {
      const c = list[0]
      const sources = new Set(
        services.filter(n => n.gateway === c.source).map(n => n.id)
      )
      html +=
        '<h2>Client requests</h2>' +
        rowTable(rows.filter(r => r.client === c.id && sources.has(r.source)))
    }
    return html
  }
  let previousTrace
  function render() {
    if (mode === 'metrics') metrics()
    if (mode === 'traces') {
      const html = traces()
      const pane = $('traces')
      if (html !== previousTrace) {
        const search = pane.querySelector('input')
        const focused = search === document.activeElement
        const offset = pane.querySelector('.sequence')?.scrollLeft
        pane.innerHTML = html
        if (offset && pane.querySelector('.sequence'))
          pane.querySelector('.sequence').scrollLeft = offset
        previousTrace = html
        const input = pane.querySelector('input')
        if (input) {
          input.value = search?.value || ''
          input.oninput = () => filterSpans(input)
          filterSpans(input)
          if (focused) input.focus()
        }
      }
    }
    if (mode === 'errors')
      $('errors').innerHTML =
        '<p>Recent failures, timeouts and retry attempts · Select a trace for context.</p>' +
        rowTable(rows.filter(r => bad.has(r.kind)))
    if (mode === 'lifecycle')
      $('lifecycle').innerHTML =
        '<p>Discovery and telemetry transitions observed in this tab. Reconnecting indicates a missing heartbeat.</p>' +
        table(
          ['Time · UTC', 'Component', 'Instance', 'State'],
          transitions
            .map(
              e =>
                `<tr><td>${time(e.time)}</td><td>${services.some(n => n.id === e.id) ? serviceLink(e.id) : escape(e.name)}</td><td>${escape(short(e.id))}</td><td>${badge(e.state)}</td></tr>`
            )
            .join('')
        )
    if (mode === 'clientsPage') $('clientsPage').innerHTML = web()
    if (mode === 'connection') $('connection').innerHTML = connection()
  }
  return {
    ingest,
    render,
    updateStates,
    traceLink,
    state: id => states.get(id)?.state,
    lastName: id => states.get(id)?.name,
    attach(socket) {
      socket.on('chaos', data => {
        if (!paused) chaos = data
      })
      socket.on('history', data => {
        if (paused) return
        points = data.points
        rows = data.rows
      })
      socket.on('sample', point => {
        if (!paused) {
          points.push(point)
          if (points.length > 300) points.shift()
        }
      })
    },
  }
})()
