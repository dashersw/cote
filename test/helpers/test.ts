import test, { type ExecutionContext } from 'ava'
import lifecycle from '../../src/drain'

test.after.always(() => {
  for (const component of lifecycle.components) component.close()
})

type DoneContext = ExecutionContext & { end(): void }
// AVA now expects a Promise for callback-driven integration tests.
function callback(register: typeof test | typeof test.serial) {
  return (title: string, run: (t: DoneContext) => void) =>
    register(
      title,
      t =>
        new Promise<void>(resolve => {
          run(Object.assign(t, { end: resolve }))
        })
    )
}
type Run = (t: ExecutionContext) => unknown
const serial = Object.assign(
  (title: string, run: Run) => test.serial(title, run),
  { cb: callback(test.serial) }
)
export default Object.assign((title: string, run: Run) => test(title, run), {
  after: test.after,
  cb: callback(test),
  serial,
})
