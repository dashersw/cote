import type { DiscoveryOptions } from './components/discovery'
const parser = {
  bool: (v: string) => v.toLowerCase() == 'true', // node always converts process.env values to string, so no need to check
  // for type: https://nodejs.org/api/process.html#process_process_env
  int: (v: string) => parseInt(v, 10), // see above for skipping type checks
  str: (v: string) => v,
  exists: (v: string) => !!v,
}

const defaultOptions = {
  environment: '',
  useHostNames: false,
  broadcast: null,
  multicast: null,
  logUnknownEvents: true,
}

type Setting = {
  [K in keyof DiscoveryOptions]-?: [
    K,
    (value: string) => NonNullable<DiscoveryOptions[K]>,
  ]
}[keyof DiscoveryOptions]
const envVarOptionsMap = {
  COTE_BROADCAST_ADDRESS: ['broadcast', parser.str],
  COTE_ENV: ['environment', parser.str],
  COTE_USE_HOST_NAMES: ['useHostNames', parser.exists],
  COTE_MULTICAST_ADDRESS: ['multicast', parser.str],
  COTE_CHECK_INTERVAL: ['checkInterval', parser.int],
  COTE_HELLO_INTERVAL: ['helloInterval', parser.int],
  COTE_HELLO_LOGS_ENABLED: ['helloLogsEnabled', parser.bool],
  COTE_STATUS_LOGS_ENABLED: ['statusLogsEnabled', parser.bool],
  COTE_LOG: ['log', parser.bool],
  COTE_SEND_ERROR_STACK: ['sendErrorStack', parser.bool],
  COTE_LOG_UNKNOWN_EVENTS: ['logUnknownEvents', parser.bool],
  COTE_NODE_TIMEOUT: ['nodeTimeout', parser.int],
  COTE_IGNORE_PROCESS: ['ignoreProcess', parser.bool],
} satisfies Record<`COTE_${string}`, Setting>

export default (
  options: DiscoveryOptions,
  env: NodeJS.ProcessEnv = process.env
): DiscoveryOptions => {
  const environmentSettings: Record<string, unknown> = {}

  Object.entries(envVarOptionsMap).forEach(([envVar, [setting, parser]]) => {
    const value = env[envVar]
    if (value !== undefined) environmentSettings[setting] = parser(value)
  })

  if (!env.COTE_BROADCAST_ADDRESS && env.DOCKERCLOUD_IP_ADDRESS) {
    environmentSettings.broadcast = '10.7.255.255'
  }

  const plugins: Record<string, Record<string, unknown>> = Object.create(null)
  const keys = Object.keys(env).filter(k => k.slice(0, 15) == 'COTE_DISCOVERY_')

  keys.forEach(k => {
    const keyName = k.slice(15)
    const keyArray = keyName.split('_').map(k => k.toLowerCase())
    const pluginName = keyArray.shift()
    if (!pluginName || pluginName in Object.prototype) return

    const pluginObj = (plugins[pluginName] ??= {})

    keyArray.forEach(k => {
      const raw =
        env[`COTE_DISCOVERY_${pluginName.toUpperCase()}_${k.toUpperCase()}`]
      pluginObj[k] =
        pluginName === 'redis' &&
        (k === 'port' || k === 'db') &&
        raw !== undefined
          ? Number(raw)
          : raw
    })

    // Discovery plugins (such as redis) may not have access to real IP addresses.
    // Therefore we automatically default to `true` for `COTE_USE_HOST_NAMES`,
    // since host names are accurate.
    environmentSettings.useHostNames = true
  })

  return { ...plugins, ...defaultOptions, ...environmentSettings, ...options }
}
