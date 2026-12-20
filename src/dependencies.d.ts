declare module '@dashersw/axon' {
  const axon: typeof import('./transport').axon
  export default axon
}
declare module '@dashersw/node-discover' {
  const discover: typeof import('./transport').Discover
  export default discover
}
declare module 'charm' {
  export default function createTerminal(): import('./components/monitor').Terminal
}
