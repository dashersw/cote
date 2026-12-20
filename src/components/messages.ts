// Match the same ::-delimited segments as the responder. Walk the pattern
// without turning advertised names into executable regular expressions.
function matches(pattern: string[], parts: string[]) {
  let i = 0
  let j = 0
  let glob = -1
  let start = 0
  while (j < parts.length) {
    if (pattern[i] === '**') {
      glob = i++
      start = j
    } else if (pattern[i] === '*' || pattern[i] === parts[j]) {
      i++
      j++
    } else if (glob !== -1) {
      i = glob + 1
      j = ++start
    } else {
      return false
    }
  }
  return pattern.slice(i).every(part => part === '**')
}

export default function matcher(messages?: readonly string[]) {
  // Absence means legacy. An empty list means no registered handlers.
  if (!Array.isArray(messages)) return null
  const exact = new Set(messages)
  const patterns = messages
    .filter(name => typeof name === 'string' && name.includes('*'))
    .map(name => name.split('::'))
  return (type: string) => {
    if (exact.has(type)) return true
    if (!patterns.length) return false
    const parts = type.split('::')
    return patterns.some(pattern => matches(pattern, parts))
  }
}
