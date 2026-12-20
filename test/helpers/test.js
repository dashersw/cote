const test = require('ava').default

test.after.always(() => {
  for (const component of require('../../src/drain').components)
    component.close()
})

// AVA now expects a Promise for callback-driven integration tests.
function callback(register) {
  return (title, run) =>
    register(
      title,
      t =>
        new Promise(resolve => {
          t.end = resolve
          run(t)
        })
    )
}

module.exports = Object.assign((...args) => test(...args), {
  after: test.after,
  cb: callback(test),
  serial: Object.assign((...args) => test.serial(...args), {
    cb: callback(test.serial),
  }),
})
