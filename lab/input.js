export const defaults = Object.freeze({capacityKiB:256,latencyMs:80,dwellMs:120})
const limits = {capacityKiB:[1,1_048_576],latencyMs:[1,60_000],dwellMs:[0,600_000]}
const within = (n,min,max) => Number.isSafeInteger(n) && n >= min && n <= max

// Import only numeric input. Discard stored scores and arbitrary text before
// rendering, producing CSV, or replaying the scenario in either environment.
export function decodeInput(text) {
  const {schemaVersion = 1,chapterIndexBase,scenario,parameters = {}} = JSON.parse(text.replace(/^\uFEFF/,''))
  if (schemaVersion !== 1 || chapterIndexBase !== 0) throw new Error('Expected schemaVersion 1 and chapterIndexBase 0')
  const {length,trace} = scenario ?? {}
  if (!within(length,1,1_000_000) || !Array.isArray(trace) || !within(trace.length,1,10_000)
      || trace.some(position=>!within(position,0,length-1))) {
    throw new RangeError('Check scenario.length and scenario.trace (1–10000 zero-based positions)')
  }
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    throw new TypeError('Expected parameters object')
  }
  for (const [key,value] of Object.entries(parameters)) {
    if (!Object.hasOwn(limits,key)) throw new Error('Unknown parameters')
    if (!within(value,...limits[key])) throw new RangeError('Invalid '+key)
  }
  return {scenario:{id:'custom',name:'自定义',length,trace},parameters:{...defaults,...parameters}}
}
