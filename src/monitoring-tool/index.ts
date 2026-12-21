import { FrameSizeError } from '../components/framing'
import { History } from './history'
import type { Report } from './telemetry'
import type { PeerNode } from '../components/discovery'
import { Server } from 'socket.io'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import _ from 'lodash'
import portfinder from 'portfinder'
import fs from 'fs'
import Monitor from '../components/monitor'
import Publisher from '../components/publisher'
type Nodes = Record<string, PeerNode>
type Links = Record<string, { source: string; target: Array<string | null> }>
interface Graph {
  nodes: Array<{
    id: string
    name: string
    type: string
    role?: string
    actor?: boolean
    gateway?: string
    messages?: string[]
    requests?: string[]
    respondsTo?: string[]
    broadcasts?: string[]
    subscribesTo?: string[]
    environment?: string
    serviceKey?: string
    subset?: string
    namespace?: string
    key?: string
  }>
  links: Array<{ source: number; target: number }>
}
export default function monitoringTool(
  port?: number,
  options: { payloads?: boolean; traceAll?: boolean } = {}
) {
  const server = createServer(handler)
  const io = new Server(server)

  // Keep the published status feed for external cote subscribers.
  const monitor = new Monitor(
    {
      name: 'monitor',
      traceAll: options.traceAll,
      telemetry: options.payloads ? 'payloads' : 'metadata',
    },
    { disableScreen: true }
  )

  const dashboard = io.of('/monitoring')
  const history = new History()
  dashboard.on('connection', client =>
    client.emit('history', { points: history.points, rows: history.rows })
  )
  const sampleTimer = setInterval(
    () => dashboard.emit('sample', history.sample()),
    1000
  )
  monitor.sock.on('telemetry', (report: Report) => {
    if (!monitor.discovery?.nodes[report.id]) return
    history.record(report)
    dashboard.emit('telemetry', report)
  })

  const publisher = new Publisher({
    name: 'status publisher',
    broadcasts: ['statusUpdate'],
    namespace: 'monitoring',
    key: 'monitoring',
  })

  // Graph related variables
  const graph: Graph = {
    nodes: [],
    links: [],
  }
  const rawLinks: Links = {}

  const onPort = (err: Error, port: number) => {
    if (monitor.closed || monitor.draining) return
    if (err) throw err
    server.listen(port, options.payloads ? '127.0.0.1' : undefined)
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code != 'EADDRINUSE') throw err

      portfinder.getPort({ port: port + 1 }, onPort)
    })
  }

  portfinder.getPort({ port: port || 5555 }, onPort)

  monitor.on('status', function (status) {
    const discovery = monitor.discovery
    if (!discovery) return
    const node = discovery.nodes[status.id]
    if (!node) return

    if (node.processId == discovery.me.processId) return

    rawLinks[status.id] = {
      source: status.id,
      target: status.nodes,
    }
  })

  monitor.sock.sock.on('bind', () => {
    monitor.discovery?.on('removed', function (node) {
      delete rawLinks[node.id]
      const removedNode = node.id

      for (const nodeId in rawLinks) {
        const rawLink = rawLinks[nodeId]

        const removedNodeIndex = rawLink.target.indexOf(removedNode)
        if (removedNodeIndex > -1) {
          rawLink.target.splice(removedNodeIndex, 1)
          if (!rawLink.target.length) delete rawLinks[nodeId]
        }
      }
    })
  })

  monitor.cleanup = () => {
    clearInterval(sampleTimer)
    clearInterval(interval)
    publisher.close()
    io.close()
  }

  const interval = setInterval(function () {
    const discovery = monitor.discovery
    if (!discovery) return
    graph.nodes = []

    const hosts = getHosts(discovery.nodes, discovery.me.processId)
    graph.nodes = graph.nodes.concat(hosts)

    const processes = getProcesses(discovery.nodes, discovery.me.processId)
    graph.nodes = graph.nodes.concat(processes)

    const nodes = getNodes(discovery.nodes, discovery.me.processId)
    graph.nodes = graph.nodes.concat(nodes)

    // Update links
    const indexMap: Record<string, number> = {}
    graph.nodes.forEach(function (node, index) {
      indexMap[node.id] = index
    })
    graph.links = getLinks(rawLinks, indexMap)

    const ids = new Set(nodes.map(n => n.id))
    const connections = graph.links.filter(
      link =>
        ids.has(graph.nodes[link.source].id) &&
        ids.has(graph.nodes[link.target].id)
    ).length
    history.topology(ids, processes.length, hosts.length, connections)

    // The local dashboard does not need a discovery bridge to this process.
    dashboard.emit('statusUpdate', graph)
    // The local dashboard is independent of the legacy AMP feed. Skip only
    // an oversized snapshot and retry with the next live topology.
    try {
      publisher.publish('statusUpdate', graph)
    } catch (error) {
      if (!(error instanceof FrameSizeError)) throw error
    }
  }, 5000)

  const assets = new Map([
    ['/insights.js', ['insights.js', 'text/javascript']],
    ['/monitor.css', ['monitor.css', 'text/css']],
    ['/cote.png', ['cote.png', 'image/png']],
  ])
  function handler(req: IncomingMessage, res: ServerResponse) {
    const [file, type] = assets.get(req.url!) ?? [
      'index.html',
      'text/html; charset=utf-8',
    ]
    fs.readFile(__dirname + '/frontend/' + file, function (err, data) {
      if (err) {
        res.writeHead(500)
        return res.end('Error loading ' + file)
      }
      res.writeHead(200, { 'Content-Type': type })
      res.end(data)
    })
  }

  function getProcesses(nodes: Nodes, localId: string) {
    const processes = _.groupBy(nodes, 'processId')

    return _.map(processes, (process, processId) => ({
      id: processId,
      type: 'process',
      name: process[0].processCommand,
    })).filter(function (process) {
      return process.id != localId
    })
  }

  function getHosts(nodes: Nodes, localId: string) {
    const nodesByHosts = _.groupBy(nodes, 'hostName')

    _.forEach(nodesByHosts, (nodesByHost, hostId) => {
      const nodesByProcess = _.groupBy(nodesByHost, 'processId')

      _.forEach(nodesByProcess, (processNodes, processId) => {
        if (processId == localId) return

        rawLinks[processId] = {
          source: processId,
          target: processNodes.map(function (node) {
            return node.id
          }),
        }
      })

      rawLinks[hostId] = {
        source: hostId,
        target: Object.keys(nodesByProcess),
      }
    })

    return _.map(Object.keys(nodesByHosts), host => ({
      id: host,
      type: 'host',
      name: host,
    }))
  }

  // Keep the original discovery key for existing status consumers.
  function scope(key: string) {
    const prefix = /^(?:\$\$|(.*?):\$\$)/.exec(key)
    return {
      environment: prefix?.[1] ?? '',
      serviceKey: key.slice(prefix?.[0].length ?? 0),
    }
  }

  function getNodes(nodes: Nodes, localId: string) {
    const filtered = _.filter(nodes, node => node.processId != localId)

    const simplifiedNodes = _.map(filtered, node => ({
      id: node.id,
      type: 'node',
      name: node.advertisement.name,
      role: node.advertisement.axon_type,
      actor: node.advertisement.actor,
      gateway: node.advertisement.gateway,
      messages: node.advertisement.messages,
      requests: node.advertisement.requests,
      respondsTo: node.advertisement.respondsTo,
      broadcasts: node.advertisement.broadcasts,
      subscribesTo: node.advertisement.subscribesTo,
      ...scope(node.advertisement.key),
      subset: node.advertisement.subset,
      namespace: node.advertisement.namespace,
      key: node.advertisement.key,
    }))

    return simplifiedNodes
  }

  function getLinks(rawLinks: Links, indexMap: Record<string, number>) {
    const links = _.map(rawLinks, rawLink =>
      rawLink.target.map(target => ({
        // A missing peer must not resolve to the first host (index zero).
        source: target === null ? -1 : indexMap[target],
        target: indexMap[rawLink.source],
      }))
    )

    return _.flatten(links).filter(link => link.source >= 0 && link.target >= 0)
  }

  return { monitor, server, dashboard }
}
