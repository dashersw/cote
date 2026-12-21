module.exports = ({ cote, scope }) => {
  const activity = cote.create({
    ...scope('audit'),
    subscribesTo: ['ledger.posted', 'receipt.sent'],
  })
  const totals = { posted: 0, sent: 0 }
  activity
    .subscribe('ledger.posted', () => totals.posted++)
    .subscribe('receipt.sent', () => totals.sent++)
  return totals
}
