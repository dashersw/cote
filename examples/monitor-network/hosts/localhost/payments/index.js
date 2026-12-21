const context = require('../../../runtime')
const { cote, scope } = context
const bank = new cote.Requester(scope('banking'))
const events = new cote.Publisher(scope('billing', 'events'))
require('./responder')(context, bank, events)
