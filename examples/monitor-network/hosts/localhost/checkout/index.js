const context = require('../../../runtime')
const { cote, scope } = context
const inventory = new cote.Requester(scope('stock'))
const payments = new cote.Requester(scope('billing'))
require('./audit')(context)
require('./responder')(context, inventory, payments)
