import type Component from './component'

// All decorated component classes use the same discovery settings.
let environment = ''
let useHostNames = false

const settings = {
  get environment() {
    return environment
  },
  setEnvironment(value?: string) {
    if (!value) return
    environment = value + ':'
  },
  get useHostNames() {
    return useHostNames
  },
  setUseHostNames(value = false) {
    useHostNames = value
  },
}

// Match class members, which do not show up in Object.keys or for...in.
export function installMembers(target: object, members: object) {
  const descriptors = Object.getOwnPropertyDescriptors(members)
  for (const descriptor of Object.values(descriptors))
    descriptor.enumerable = false
  Object.defineProperties(target, descriptors)
}

// Deep imports used these functions as mixin factories before decorators.
// Only those calls need a subclass to avoid modifying the caller's base.
export function decorationTarget<T extends new (...args: any[]) => Component>(
  target: T,
  context?: ClassDecoratorContext
): T {
  return context ? target : class extends target {}
}

export default function Configurable<
  T extends new (...args: any[]) => Component,
>(base: T, context?: ClassDecoratorContext) {
  const target = decorationTarget(base, context)
  installMembers(target, settings)
  return target as T & typeof settings
}
