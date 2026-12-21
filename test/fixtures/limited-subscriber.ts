import cote from '../../src'
import { context } from '../../src/monitoring-tool/trace'

const [environment, port, key] = process.argv.slice(2)
cote({ environment, port: Number(port), helloInterval: 100, log: false })
const subscriber = new cote.Subscriber({ name: 'limited', key })
subscriber.on('tick', value => {
  process.send!({ value, traced: !!context.getStore()?.traceId })
})
subscriber.sock.sock.on('socket close', () => process.send!('disconnected'))
process.once('disconnect', () => process.exit())
