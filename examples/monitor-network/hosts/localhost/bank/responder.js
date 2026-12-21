module.exports = ({ cote, scope }) => {
  const { setTimeout: delay } = require('node:timers/promises')
  new cote.Responder(scope('banking')).on(
    'authorize',
    async ({ order, amount }) => {
      await delay(50 + Math.random() * 100)
      return { order, amount, approved: true }
    }
  )
}
