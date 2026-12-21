module.exports = ({ cote, scope, port }) => {
  const http = require('node:http').createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(require('node:fs').readFileSync(__dirname + '/checkout.html'))
  })
  const io = new (require('socket.io').Server)(http)
  new cote.Sockend(io, {
    name: 'Web gateway',
    key: 'orders',
    routeByType: true,
  })
  http.listen(port + 1, '127.0.0.1', () =>
    console.log('Web checkout http://127.0.0.1:' + (port + 1))
  )
}
