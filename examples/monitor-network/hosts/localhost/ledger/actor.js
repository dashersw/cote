module.exports = ({ cote, scope }) => {
  const audit = cote.create({
    ...scope('audit'),
    broadcasts: ['ledger.posted', 'receipt.sent'],
  })
  cote
    .create(scope('billing', 'events'))
    .subscribe('payment.captured', ({ order }) =>
      audit.publish('ledger.posted', { order })
    )
}
