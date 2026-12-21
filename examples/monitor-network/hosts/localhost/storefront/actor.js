module.exports = ({ cote, scope, chaos }) => {
  const shop = cote.create(scope('store'))
  let sequence = 0,
    pending = 0
  setInterval(async () => {
    if (pending >= 20) return
    pending++
    const order = ++sequence
    const amount = 20 + (order % 80)
    try {
      const result = await shop.send('checkout', { order, amount })
      if (chaos) {
        const valid =
          result?.order === order &&
          result.payment?.order === order &&
          result.payment.amount === amount &&
          result.payment.approved === true &&
          ['Warehouse A', 'Warehouse B'].includes(result.warehouse)
        process.send({
          kind: valid ? 'completed' : 'mismatch',
          order,
          worker: result?.warehouse,
        })
      }
    } catch (error) {
      if (chaos) process.send({ kind: 'failed', order })
      else console.error(error.message)
    } finally {
      pending--
    }
  }, 150)
}
