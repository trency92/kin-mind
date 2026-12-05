/**
 * What she has learned about doing a piece of work, offered to the helper she hands it to.
 *
 * Her own turns can read `read_procedure_memory` (chat_tools.py); a worker is a separate DSH
 * session with no such tool, so the usable methods have to travel with the task. Only methods that
 * passed the gates (`status: active`, `executable: true`) are offered, and only when their words
 * overlap the task: an unrelated method is worse than none.
 *
 * This is a hint, not an instruction. The worker is told to check that the method's preconditions
 * still hold and to ignore it when they do not.
 */
export interface ProcedureView {
  id?: string
  status?: string
  executable?: boolean
  /** Set by Core's read: a candidate whose evidence and environment are still current. */
  offerable?: boolean
  title?: string
  applicable_when?: string
  steps?: string[]
  counterexamples?: string[]
}

/** Character bigrams: enough to see two Chinese sentences are about the same thing without a tokenizer. */
function grams(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/[\s，。、；：！？,.;:!?（）()\[\]【】<>《》"'`~@#$%^&*_+=|\\/-]+/g, '')
  const out = new Set<string>()
  for (let index = 0; index < clean.length - 1; index++) out.add(clean.slice(index, index + 2))
  return out
}

const MAX_HINT = 1500

/** A stored field is untrusted: an older or damaged row may hold something that is not a list of strings. */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Whether a task has enough words to judge relevance at all; a two-word greeting never matches. */
export function matchable(task: string): boolean {
  return grams(task).size >= 3
}

/** Methods with the given status whose words overlap the task, best first. */
function ranked(procedures: readonly ProcedureView[], task: string, limit: number, status: string,
  eligible: (procedure: ProcedureView) => boolean = () => true): { procedure: ProcedureView; score: number }[] {
  const wanted = grams(task)
  if (wanted.size < 3) return []
  return procedures.flatMap((procedure) => {
    if (!procedure || procedure.status !== status || !eligible(procedure)) return []
    if (status === 'active' && procedure.executable !== true) return []
    const words = grams([text(procedure.title), text(procedure.applicable_when), ...strings(procedure.steps)].join(''))
    let score = 0
    for (const gram of words) if (wanted.has(gram)) score++
    return score > 2 ? [{ procedure, score }] : []
  }).sort((left, right) => right.score - left.score).slice(0, limit)
}

export function procedureHint(procedures: readonly ProcedureView[], task: string, limit = 3): string {
  const scored = ranked(procedures, task, limit, 'active')
  if (!scored.length) return ''
  const lines = scored.map(({ procedure }) => {
    const steps = strings(procedure.steps).slice(0, 5).map((step, index) => `${index + 1}. ${step}`).join(' ')
    const counter = strings(procedure.counterexamples).slice(0, 2)
    return `- ${text(procedure.title) || '以前的做法'}：${text(procedure.applicable_when)} ${steps}${counter.length ? ` 反例：${counter.join('；')}` : ''}`.slice(0, 520)
  })
  return ('\n\n以前做过的类似流程（只是参考，先核对这次的前提还成不成立；不像就忽略）：\n' + lines.join('\n')).slice(0, MAX_HINT)
}

/** The ids of the methods the hint actually offered, so a finish credits only those. */
export function procedureIds(procedures: readonly ProcedureView[], task: string, limit = 3): string[] {
  return ranked(procedures, task, limit, 'active').flatMap(({ procedure }) => (typeof procedure.id === 'string' && procedure.id ? [procedure.id] : []))
}

/**
 * One candidate method offered as an explicit experiment: the worker may try it, but only a finish
 * that names its id credits a trial. Candidates are never presented as proven practice.
 */
export function candidateOffer(procedures: readonly ProcedureView[], task: string): { hint: string; id?: string } {
  const scored = ranked(procedures, task, 1, 'candidate', (procedure) => procedure.offerable === true)
  const procedure = scored[0]?.procedure
  const id = typeof procedure?.id === 'string' && procedure.id ? procedure.id : ''
  if (!procedure || !id) return { hint: '' }
  const steps = strings(procedure.steps).slice(0, 4).map((step, index) => `${index + 1}. ${step}`).join(' ')
  const counter = strings(procedure.counterexamples).slice(0, 2)
  const line = `- 可以试一次还没转正的做法（id: ${id}）：${text(procedure.title) || '以前的做法'} ${text(procedure.applicable_when)} ${steps}${counter.length ? ` 反例：${counter.join('；')}` : ''}`
  return {
    id,
    hint: ('\n\n这次也可以试一个还没转正的做法（只在确实适用时用；用了就在收尾的 method 里写它的 id，没用就留空）：\n' + line).slice(0, MAX_HINT),
  }
}
