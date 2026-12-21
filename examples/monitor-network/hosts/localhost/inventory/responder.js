const { randomUUID } = require('node:crypto')
module.exports = ({ cote, scope, chaos }, pool) => {
  new cote.Responder(scope('stock')).on('reserve', async ({ order }) => {
    const token = randomUUID()
    // Only the simulated read-only lookup can be retried. Never replay a charge.
    const pick = attempt =>
      pool.send({
        type: 'pick',
        order,
        token,
        attempt,
        __timeout: chaos ? 850 : 5000,
      })
    let result
    try {
      result = await pick(0)
    } catch (error) {
      if (!chaos) throw error
      process.send({ kind: 'retry' })
      result = await pick(1)
    }
    if (
      result?.token !== token ||
      result.order !== order ||
      !['Warehouse A', 'Warehouse B'].includes(result.name)
    ) {
      if (chaos) process.send({ kind: 'mismatch' })
      throw new Error('Invalid warehouse response')
    }
    if (chaos)
      process.send({ kind: 'picked', worker: result.name, pid: result.pid })
    return result.name
  })
}
