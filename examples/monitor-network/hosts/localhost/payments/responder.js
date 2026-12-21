module.exports = ({ cote, scope }, bank, events) => {
  new cote.Responder(scope('billing')).on(
    'charge',
    async ({ order, amount }) => {
      const receipt = await bank.send({ type: 'authorize', order, amount })
      events.publish('payment.captured', receipt)
      return receipt
    }
  )
}
