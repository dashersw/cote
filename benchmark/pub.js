var cote = require('..'),
  program = require('commander').program

program
  .option('-t, --per-tick <n>', 'messages per tick [1000]', Number)
  .option('-s, --size <n>', 'message size in bytes [1024]', Number)
  .option('-d, --duration <n>', 'duration of test [5000]', Number)
  .parse(process.argv)

var publisher = new cote.Publisher({
  name: 'testPub',
  broadcasts: ['test'],
})

publisher.on('ready', function () {
  publisher.on('added', function () {
    console.log('pub bound')
    more()
  })
})

var perTick = program.opts().perTick || 1000
var buf = Buffer.from(Array(program.opts().size || 1024).join('a'))
console.log('sending %d per tick', perTick)
console.log('sending %d byte messages', buf.length)

function more() {
  for (var i = 0; i < perTick; ++i) publisher.publish('test', buf)
  setImmediate(more)
}
