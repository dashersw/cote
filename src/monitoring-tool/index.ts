import { Server } from 'socket.io'
import type { PeerNode } from '../types'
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
import Sockend from '../components/sockend'
type Nodes = Record<string, PeerNode>
type Links = Record<string, { source: string; target: Array<string | null> }>
interface Graph {
  nodes: Array<{ id: string; name: string; type: string }>
  links: Array<{ source: number; target: number }>
}
export default function monitoringTool(port?: number) {
  const server = createServer(handler)
  const io = new Server(server)

  // Instantiate a monitor, sockend and publisher components
  const monitor = new Monitor(
    {
      name: 'monitor',
    },
    { disableScreen: true }
  )

  new Sockend(io, {
    name: 'sockend',
    namespace: 'monitoring',
    key: 'monitoring',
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
    server.listen(port)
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
    clearInterval(interval)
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

    // Publish the output
    publisher.publish('statusUpdate', graph)
  }, 5000)

  function handler(req: IncomingMessage, res: ServerResponse) {
    fs.readFile(__dirname + '/frontend/index.html', function (err, data) {
      if (err) {
        res.writeHead(500)
        return res.end('Error loading index.html')
      }
      res.writeHead(200)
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

  function getNodes(nodes: Nodes, localId: string) {
    const filtered = _.filter(
      nodes,
      node =>
        node.processId != localId &&
        node.advertisement.name != 'sockendSub' &&
        node.advertisement.name != 'sockendReq'
    )

    const simplifiedNodes = _.map(filtered, node => ({
      id: node.id,
      type: 'node',
      name: node.advertisement.name,
    }))

    return simplifiedNodes
  }

  function getLinks(rawLinks: Links, indexMap: Record<string, number>) {
    const links = _.map(rawLinks, rawLink =>
      rawLink.target.map(target => ({
        // flip source & target for semantics :)
        source: target === null ? 0 : indexMap[target], // monitor.discovery.nodes[target].advertisement.name + '#' + target,
        target: indexMap[rawLink.source], // monitor.discovery.nodes[rawLink.source].advertisement.name +
        // '#' + rawLink.source
      }))
    )

    return _.flatten(links).filter(link => link.source && link.target)
  }

  return { monitor, server }
}
