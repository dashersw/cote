const test = require('./helpers/test')
const LogSuppress = require('../lib/log-suppress')
const r = require('randomstring')
const async = require('async')

const environment = r.generate()
const { TimeBalancedRequester, Responder } = require('../')({ environment })

LogSuppress.init(console)

test.cb('Supports disconnection', t => {
  const key = r.generate()

  const requester = new TimeBalancedRequester({
    name: `${t.title}: keyed requester`,
    key,
  })
  const responder = new Responder({ name: `${t.title}: keyed responder`, key })
  const responder2 = new Responder({
    name: `${t.title}: keyed responder2`,
    key,
  })
  const responder3 = new Responder({
    name: `${t.title}: keyed responder3`,
    key,
  })

  requester.CALCULATION_TIMEOUT = 1000

  const responders = [responder, responder2, responder3]

  ;[responder, responder2].forEach(r =>
    r.sock.on('connect', () => {
      r.close()
    })
  )

  responders.forEach(r =>
    r.on('test', req => {
      return new Promise((resolve, reject) => {
        let handler = resolve
        if (req.args.slice(-1) % 3) handler = reject

        setTimeout(() => handler(req.args), Math.random() * 1000 + 500)
      })
    })
  )

  async.timesLimit(
    10,
    2,
    (time, done) => {
      if (time == 9) {
        t.true(responder.closed && responder2.closed)
        t.end()
      }
      requester.send({ type: 'test', args: [5, 2, time] }).catch(() => {})
      setTimeout(() => done(), 500)
    },
    (err, results) => {}
  )
})
