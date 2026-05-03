// Client-side conversation compressor.
// Keeps recent messages verbatim and summarizes older assistant turns.

export function compressConversationHistory(messages, maxFull = 6, maxCompressed = 8) {
  const reversed = [...(messages || [])].reverse()
  const out = []

  reversed.forEach((msg, i) => {
    if (i >= maxFull + maxCompressed) return
    const role = msg.role === 'assistant' ? 'assistant' : 'user'

    if (i < maxFull) {
      out.unshift({
        role,
        content: String(msg.content || '').slice(0, role === 'user' ? 2000 : 2500),
        chartTitle: msg.chartTitle
      })
      return
    }

    // Compressed zone
    if (role === 'user') {
      out.unshift({ role: 'user', content: String(msg.content || '').slice(0, 300) })
      return
    }

    const hint = msg.chartTitle || String(msg.content || '').slice(0, 80)
    out.unshift({ role: 'assistant', content: `[Prior answer about: ${hint}]` })
  })

  return out
}

