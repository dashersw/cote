const context = require('../../../runtime')
const { cote, scope } = context
const warehouses = new cote.PendingBalancedRequester(
  scope('stock', 'fulfillment')
)
require('./responder')(context, warehouses)
