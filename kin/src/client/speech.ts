/**
 * How a spoken reply is cut up: a voice companion should start on the first sentence instead of
 * waiting for the whole reply to be synthesized, and each piece stays short enough that a pause
 * between pieces is barely noticeable. Pure, so the split can be tested without a browser.
 */
const ENDS = '。！？!?；;…'

export function speechChunks(text: string, max = 180): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  // An English full stop ends a sentence only before whitespace or the end, so "3.5" stays whole.
  const marked = clean.replace(/\.(?=\s|$)/g, '.\u0001')
  const sentences = marked.match(/[^。！？!?；;…\u0001]+[。！？!?；;…\u0001]*/g) ?? [marked]
  const chunks: string[] = []
  let buffer = ''
  for (const raw of sentences) {
    const sentence = raw.replace(/\u0001/g, '').trim()
    if (!sentence) continue
    if (sentence.length > max) {
      if (buffer) { chunks.push(buffer); buffer = '' }
      for (let at = 0; at < sentence.length; at += max) chunks.push(sentence.slice(at, at + max))
      continue
    }
    if (buffer.length + sentence.length > max) { chunks.push(buffer); buffer = sentence }
    else buffer += sentence
  }
  if (buffer) chunks.push(buffer)
  return chunks.filter((chunk) => chunk.trim().length > 0)
}
