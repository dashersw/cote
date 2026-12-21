module.exports = ({ cote, scope }, inventory, payments) => {
  new cote.Responder({ ...scope('store'), respondsTo: ['checkout'] }).on(
    'checkout',
    async ({ order, amount }) => {
      const warehouse = await inventory.send({ type: 'reserve', order })
      const payment = await payments.send({ type: 'charge', order, amount })
      return { order, warehouse, payment }
    }
  )
}
