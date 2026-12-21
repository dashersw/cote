import type { PeerNode } from '../../src/components/discovery'

export default function peer(id: string): PeerNode {
  return {
    id,
    processId: 'remote',
    processCommand: 'node service.js',
    hostName: 'localhost',
    address: '127.0.0.1',
    port: 12345,
    lastSeen: Date.now(),
    isMaster: false,
    isMasterEligible: true,
    weight: 1,
    advertisement: { name: id, type: 'service', key: '' },
  }
}
