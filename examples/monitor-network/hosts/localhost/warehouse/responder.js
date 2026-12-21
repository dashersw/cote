module.exports = ({ cote, scope, name, chaos }) => {
  const warehouse = new cote.Responder(scope('stock', 'fulfillment'))
  warehouse.on('pick', ({ order, token, attempt }, reply) => {
    // Miss the deadline, then finish the handler so pending counts settle.
    const late = chaos && !attempt && Math.random() < 0.06
    if (late) process.send({ kind: 'dropped' })
    const delay = chaos
      ? 70 + Math.random() * 400
      : (name === 'Warehouse A' ? 180 : 460) + Math.random() * 65
    setTimeout(
      () => reply(null, { order, token, name, pid: process.pid }),
      late ? 1600 : delay
    )
  })
}
