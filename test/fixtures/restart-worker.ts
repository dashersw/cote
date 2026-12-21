import cote from '../../src'

const [environment, port, key, mode, tcp] = process.argv.slice(2)
cote({ environment, port: Number(port), helloInterval: 80, log: false })
process.send!('ready')
process.once('message', () => {
  const actor = cote.create({ key, port: Number(tcp) })
  if (mode === 'rpc') {
    actor.on('version', async ({ id }) => ({ id, pid: process.pid }))
    actor.on('hold', () => {
      process.send!('started')
    })
  } else {
    process.on('message', id => {
      actor.publish('changed', { id, pid: process.pid })
      process.send!({ published: id })
    })
  }
  const service = actor.responder ?? actor.publisher
  const socket = 'socks' in service.sock ? service.sock : service.sock.sock
  socket.on('bind', () => process.send!(service.advertisement.port))
})
process.once('disconnect', () => process.exit())
