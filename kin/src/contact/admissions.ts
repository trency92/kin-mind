/**
 * Why a group message did or did not become a turn: the owner can see the last few decisions for
 * each group instead of guessing why she answered, listened, chimed in or stopped.
 * Pure shaping; the data lives with the inbox and is shown on the people page.
 */
export type AdmissionKind = 'mention' | 'backlog' | 'chime' | 'stopped'

export interface Admission {
  at: string
  kind: AdmissionKind
  sender?: string
  /** For `backlog`: how many messages are now waiting for an @. */
  pending?: number
}

export function appendAdmission(
  map: Record<string, Admission[]>, key: string, entry: Admission, max = 6,
): Record<string, Admission[]> {
  return { ...map, [key]: [...(map[key] ?? []), entry].slice(-max) }
}

export function admissionNote(entry: Admission): string {
  const who = entry.sender?.trim() || '有人'
  switch (entry.kind) {
    case 'mention': return `${who} @ 了她，接进这一轮`
    case 'backlog': return `${who} 没 @，先听着${entry.pending ? `（${entry.pending} 条等 @）` : ''}`
    case 'chime': return '她插了一句'
    case 'stopped': return '主人叫停'
  }
}
