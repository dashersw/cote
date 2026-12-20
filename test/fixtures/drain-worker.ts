import createCote from '../../src'
const cote = createCote({ log: false, port: Number(process.argv[3]) })
const key = process.argv[2]
const responder = new cote.Responder({ name: 'worker', key })
const downstream = new cote.Requester({
  name: 'downstream',
  key: key + '-next',
})

responder.on('work', async () => {
  const draining = cote.drain()
  draining.then(() => process.disconnect())
  return downstream.send({ type: 'next' })
})
