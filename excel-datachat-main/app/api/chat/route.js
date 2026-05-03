import { NextResponse } from 'next/server'
import Groq from 'groq-sdk'

export const runtime = 'nodejs'

const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.1-8b-instant'

function getRequestId(request) {
  return (
    request.headers.get('x-request-id') ||
    (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `req_${Date.now()}_${Math.random().toString(16).slice(2)}`)
  )
}

function json(data, { status = 200, requestId, headers } = {}) {
  return NextResponse.json(data, {
    status,
    headers: {
      'x-request-id': requestId || '',
      ...(headers || {})
    }
  })
}

function getGroqClient() {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 10) return null
  // Note: groq-sdk supports request timeouts via internal fetch/AbortController.
  return new Groq({ apiKey, timeout: 30000 })
}

function extractJsonObject(text) {
  if (typeof text !== 'string') return null
  // Fast path.
  try { return JSON.parse(text) } catch {}
  // Robust path: pull the first {...} block (models sometimes prepend/append text).
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch { return null }
}

function toSafeAssistantAnswer(text) {
  const cleaned = sanitizeStr(String(text || '').replace(/```json|```/gi, '').trim())
  if (!cleaned) return FALLBACK.answer
  return cleaned.slice(0, 800)
}

function isGreeting(text) {
  const s = String(text || '').trim().toLowerCase()
  if (!s) return false
  // Pure greetings / small talk
  return /^(hi|hello|hey|yo|sup|good (morning|afternoon|evening)|hiya|howdy|thanks|thank you|ok|okay|cool|great|nice|got it|sounds good)[!. ]*$/i.test(
    s
  )
}

function isSmallTalk(text) {
  const s = String(text || '').trim().toLowerCase()
  if (!s) return false
  return /^(what'?s up|wassup|how are you|how'?s it going|who are you|tell me a joke|good night|goodbye|bye|see you)[!. ]*$/i.test(s)
}

function isLikelyDataQuestion(text) {
  const s = String(text || '').toLowerCase()
  if (!s) return false
  return /\b(data|dataset|file|sheet|row|column|table|average|mean|median|sum|total|count|max|min|trend|chart|plot|compare|group|filter|summary|summarize|summarise|outlier|correlation|sales|revenue|profit|expense)\b/i.test(s)
}

function normalizeUserMessage(text) {
  return String(text || '')
    .replace(/\bsummarise\b/gi, 'summarize')
    .replace(/\bsumary\b/gi, 'summary')
    .replace(/\bsummry\b/gi, 'summary')
    .replace(/\bsumamry\b/gi, 'summary')
    .replace(/\bdetials\b/gi, 'details')
    .replace(/\baverge\b/gi, 'average')
}

function pickGreeting({ hasData, lastAssistantText }) {
  const choicesWithData = [
    "Hey! What would you like to explore in your data?",
    "Hi! Want a quick summary or a specific question?",
    "Hello! What should we look at first—totals, trends, or outliers?"
  ]
  const choicesNoData = [
    "Hey! Upload an Excel/CSV file and I’ll help you analyze it.",
    "Hi! Drop a spreadsheet here—then ask me anything about it.",
    "Hello! Upload a file and tell me what you want to find."
  ]
  const pool = hasData ? choicesWithData : choicesNoData
  const last = String(lastAssistantText || '').trim()
  const filtered = pool.filter(s => s !== last)
  const pickFrom = filtered.length ? filtered : pool
  return pickFrom[Math.floor(Math.random() * pickFrom.length)]
}

const rateMap = new Map()
function checkRate(ip) {
  const now = Date.now()
  const ent = rateMap.get(ip)
  if (!ent || now > ent.resetAt) {
    rateMap.set(ip, { count: 1, resetAt: now + 60000 })
    return { allowed: true, count: 1, retryAfter: 0 }
  }
  if (ent.count >= 30) return { allowed: false, count: ent.count, retryAfter: ent.resetAt - now }
  ent.count++
  return { allowed: true, count: ent.count, retryAfter: 0 }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

function parseRetryAfterMs(err) {
  if (!err) return 0
  const headers = err.headers || err.response?.headers || null
  let header = null
  if (headers) {
    if (typeof headers.get === 'function') header = headers.get('retry-after') || headers.get('Retry-After')
    else header = headers['retry-after'] || headers['Retry-After']
  }
  if (header != null) {
    const n = parseFloat(header)
    if (Number.isFinite(n) && n >= 0) return Math.min(60000, n * 1000)
    const date = Date.parse(header)
    if (!Number.isNaN(date)) return Math.max(0, Math.min(60000, date - Date.now()))
  }
  const rawMsg = String(
    err.message || err.error?.message || err.response?.data?.error?.message || ''
  )
  const m = rawMsg.match(/try again in\s+(?:(\d+)m)?\s*(\d+(?:\.\d+)?)\s*s/i)
  if (m) {
    const minutes = m[1] ? parseInt(m[1], 10) : 0
    const seconds = parseFloat(m[2])
    return Math.max(0, Math.min(60000, (minutes * 60 + seconds) * 1000))
  }
  return 0
}

// Classify upstream AI errors so the rest of the pipeline can react meaningfully
// instead of falling back to a confusing "could you rephrase" message.
function classifyAiError(err) {
  const status = err?.status || err?.response?.status || null
  const rawMsg = String(
    err?.message || err?.error?.message || err?.response?.data?.error?.message || err
  )
  const lower = rawMsg.toLowerCase()
  const retryAfterMs = parseRetryAfterMs(err)

  if (status === 401 || lower.includes('invalid api key') || lower.includes('unauthorized')) {
    return { kind: 'auth', retryAfterMs: 0, message: rawMsg, status }
  }
  if (status === 400) {
    return { kind: 'invalid', retryAfterMs: 0, message: rawMsg, status }
  }
  // 413 = single request larger than the model's per-minute budget. Same fix
  // either way: shrink the payload and retry. Treat TPM hits the same.
  const isTpmText = lower.includes('tokens per minute') || lower.includes(' tpm')
  if (status === 413 || lower.includes('request too large') || lower.includes('please reduce your message size')) {
    return { kind: isTpmText ? 'tpm' : 'payload', retryAfterMs, message: rawMsg, status }
  }
  if (status === 429 || lower.includes('rate_limit') || lower.includes('rate limit')) {
    let kind = 'rpm'
    if (lower.includes('per day') || lower.includes('rpd') || lower.includes('per-day')) kind = 'rpd'
    else if (lower.includes('per hour') || lower.includes('rph')) kind = 'rph'
    else if (isTpmText) kind = 'tpm'
    return { kind, retryAfterMs, message: rawMsg, status }
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return { kind: 'server', retryAfterMs: retryAfterMs || 1500, message: rawMsg, status }
  }
  if (
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    err?.code === 'ETIMEDOUT' ||
    err?.name === 'AbortError'
  ) {
    return { kind: 'timeout', retryAfterMs: retryAfterMs || 1500, message: rawMsg, status }
  }
  return { kind: 'other', retryAfterMs, message: rawMsg, status }
}

function userMessageForKind(kind, retryAfterMs) {
  const secs = Math.max(1, Math.ceil((retryAfterMs || 0) / 1000))
  switch (kind) {
    case 'tpm':
      return retryAfterMs > 0
        ? `The AI's per-minute token budget is full. I'll be ready in about ${secs}s — try again in a moment.`
        : `Your context is larger than the model's per-minute token budget. Try a shorter follow-up, or click "New Chat" to reset history.`
    case 'rpm':
      return retryAfterMs > 0
        ? `Sending too quickly — try again in about ${secs}s.`
        : `Sending too quickly — try again in a few seconds.`
    case 'rph':
      return `The AI's hourly request limit was reached. Try again in about ${Math.max(1, Math.ceil(secs / 60))} minute(s), or open a new chat to reset.`
    case 'rpd':
      return `The AI's daily request limit was reached. Try again tomorrow, or check your provider plan.`
    case 'payload':
      return `Your data profile is too large for a single request. Try selecting fewer sheets or asking a more focused question.`
    case 'auth':
      return `The AI service rejected the API key. Please verify GROQ_API_KEY on the server.`
    case 'invalid':
      return `The AI request was rejected (likely an invalid model name). Check GROQ_MODEL — try \`llama-3.1-8b-instant\`.`
    case 'server':
      return `The AI service is temporarily unavailable. Please try again in a moment.`
    case 'timeout':
      return `The AI took too long to respond. Please try again.`
    default:
      return `The AI service had a hiccup. Please try again.`
  }
}

const FALLBACK = {
  answer: "I had trouble processing that. Could you rephrase your question?",
  chartType: 'none', chartTitle: '', chartData: [],
  statValue: '', statLabel: '', statSubtitle: '',
  showVisualize: false,
  showSuggestions: false,
  suggestions: []
}

function sanitizeStr(s) {
  if (typeof s !== 'string') return ''
  return s.replace(/<[^>]*>/g, '').slice(0, 2000)
}

function validateResponse(r) {
  if (!r || typeof r !== 'object') return FALLBACK
  const out = {
    answer: typeof r.answer === 'string' ? r.answer : FALLBACK.answer,
    chartType: ['bar','line','area','pie','scatter','histogram','stat','none'].includes(r.chartType) ? r.chartType : 'none',
    chartTitle: typeof r.chartTitle === 'string' ? r.chartTitle : '',
    chartData: [],
    statValue: typeof r.statValue === 'string' ? r.statValue : (r.statValue != null ? String(r.statValue) : ''),
    statLabel: typeof r.statLabel === 'string' ? r.statLabel : '',
    statSubtitle: typeof r.statSubtitle === 'string' ? r.statSubtitle : '',
    showVisualize: !!r.showVisualize,
    showSuggestions: r.showSuggestions === true,
    suggestions: Array.isArray(r.suggestions) ? r.suggestions.filter(s => typeof s === 'string').slice(0, 3) : []
  }
  // If showSuggestions is false, clear suggestions array entirely
  if (!out.showSuggestions) out.suggestions = []
  if (Array.isArray(r.chartData)) {
    out.chartData = r.chartData.map(d => {
      if (!d || typeof d !== 'object') return null
      const label = typeof d.label === 'string' ? d.label : (d.label != null ? String(d.label) : '')
      const v = parseFloat(d.value)
      const x = d.x != null ? parseFloat(d.x) : null
      if (!label && x === null) return null
      if (!Number.isFinite(v) && (x === null || !Number.isFinite(x))) return null
      const obj = { label, value: Number.isFinite(v) ? v : 0 }
      if (Number.isFinite(x)) obj.x = x
      return obj
    }).filter(Boolean)
  }
  if (out.chartType !== 'stat' && out.chartType !== 'none' && out.chartData.length === 0) {
    out.chartType = 'none'
  }
  if (out.chartType === 'pie' && out.chartData.length > 5) out.chartType = 'bar'
  return out
}

function compressHistory(messages, maxFull = 4, maxCompressed = 6) {
  const reversed = [...(messages||[])].reverse()
  const out = []
  reversed.forEach((msg, i) => {
    if (i < maxFull) {
      out.unshift({ role: msg.role, content: String(msg.content || '').slice(0, 900) })
    } else if (i < maxFull + maxCompressed) {
      if (msg.role === 'user') {
        out.unshift({ role: 'user', content: String(msg.content || '').slice(0, 180) })
      } else {
        const summary = `[Earlier: ${(msg.chartTitle || String(msg.content||'').slice(0, 48))}]`
        out.unshift({ role: 'assistant', content: summary })
      }
    }
  })
  return out
}

function trimObjectKeys(obj, maxKeys = 8) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj
  const out = {}
  Object.keys(obj).slice(0, maxKeys).forEach((k) => { out[k] = obj[k] })
  return out
}

function compactContext(context) {
  if (!context || typeof context !== 'object') return context
  const out = { ...context }

  if (Array.isArray(out.sheets)) {
    out.sheets = out.sheets.slice(0, 2).map((sheet) => ({
      name: sheet?.name,
      rowCount: sheet?.rowCount,
      columnCount: sheet?.columnCount,
      sampled: sheet?.sampled,
      columns: Array.isArray(sheet?.columns)
        ? sheet.columns.slice(0, 14).map((c) => ({
            name: c?.name,
            type: c?.type,
            nullPct: c?.nullPct,
            uniqueCount: c?.uniqueCount,
            min: c?.min,
            max: c?.max
          }))
        : [],
      groupSummaries: Array.isArray(sheet?.groupSummaries)
        ? sheet.groupSummaries.slice(0, 3).map((g) => ({
            groupBy: g?.groupBy,
            metric: g?.metric,
            agg: g?.agg,
            data: Array.isArray(g?.data) ? g.data.slice(0, 8) : []
          }))
        : []
    }))
  }

  if (out.aggregationResult?.data && Array.isArray(out.aggregationResult.data)) {
    out.aggregationResult = { ...out.aggregationResult, data: out.aggregationResult.data.slice(0, 24) }
  }

  if (Array.isArray(out.sampleRows)) {
    out.sampleRows = out.sampleRows.slice(0, 8).map((r) => trimObjectKeys(r, 8))
  }

  const encoded = JSON.stringify(out)
  if (encoded.length <= 4200) return out

  const smaller = { ...out }
  delete smaller.sampleRows
  if (Array.isArray(smaller.sheets)) {
    smaller.sheets = smaller.sheets.map((s) => ({
      ...s,
      columns: Array.isArray(s.columns) ? s.columns.slice(0, 8) : [],
      groupSummaries: Array.isArray(s.groupSummaries) ? s.groupSummaries.slice(0, 2) : []
    }))
  }
  return smaller
}

// Strip almost everything: keep just sheet shape + column names/types so the
// model still knows what data exists. Used as a last-resort retry when the
// upstream provider rejects requests for being too large.
function ultraCompactContext(context) {
  if (!context || typeof context !== 'object') return context
  const out = {}
  if (Array.isArray(context.sheets)) {
    out.sheets = context.sheets.slice(0, 1).map((sheet) => ({
      name: sheet?.name,
      rowCount: sheet?.rowCount,
      columnCount: sheet?.columnCount,
      columns: Array.isArray(sheet?.columns)
        ? sheet.columns.slice(0, 10).map((c) => ({ name: c?.name, type: c?.type }))
        : []
    }))
  }
  if (context.aggregationResult?.data && Array.isArray(context.aggregationResult.data)) {
    out.aggregationResult = {
      kind: context.aggregationResult.kind,
      groupBy: context.aggregationResult.groupBy,
      metric: context.aggregationResult.metric,
      agg: context.aggregationResult.agg,
      data: context.aggregationResult.data.slice(0, 12)
    }
  }
  return out
}

function contextForLevel(rawContext, level) {
  if (!rawContext) return rawContext
  if (level <= 0) return compactContext(rawContext)
  if (level === 1) {
    const c = compactContext(rawContext)
    if (Array.isArray(c.sheets)) {
      c.sheets = c.sheets.slice(0, 1).map((s) => ({
        ...s,
        columns: Array.isArray(s.columns) ? s.columns.slice(0, 8) : [],
        groupSummaries: Array.isArray(s.groupSummaries)
          ? s.groupSummaries.slice(0, 1).map((g) => ({
              ...g,
              data: Array.isArray(g.data) ? g.data.slice(0, 6) : []
            }))
          : []
      }))
    }
    delete c.sampleRows
    return c
  }
  return ultraCompactContext(rawContext)
}

function buildMessages(system, conversationHistory, userMessage, mode = 'normal') {
  if (mode === 'ultra') {
    const last = (conversationHistory || []).slice(-2).map((m) => ({
      role: m.role,
      content: String(m.content || '').slice(0, m.role === 'user' ? 220 : 160)
    }))
    const ultraSystem = `${system}\n\nULTRA-COMPACT MODE: Keep answer to one short sentence. Prefer chartType="none" unless an aggregationResult is provided.`
    return [
      { role: 'system', content: ultraSystem },
      ...last,
      { role: 'user', content: String(userMessage || '').slice(0, 400) }
    ]
  }
  if (mode === 'compact') {
    const compressed = compressHistory(conversationHistory, 2, 3)
    const compactSystem = `${system}\n\nCOMPACT MODE: Keep answer brief. Prefer no chart unless explicitly requested.`
    return [
      { role: 'system', content: compactSystem.slice(0, 3500) },
      ...compressed.map(m => ({ role: m.role, content: String(m.content || '').slice(0, 400) })),
      { role: 'user', content: String(userMessage || '').slice(0, 600) }
    ]
  }
  const compressed = compressHistory(conversationHistory)
  return [
    { role: 'system', content: system },
    ...compressed,
    { role: 'user', content: userMessage }
  ]
}

function buildSystemPrompt(tier, context, isSummaryRequest, intent, isExplainRequest) {
  const wantsLong = isSummaryRequest || isExplainRequest
  let prompt = `You are DataChat AI, an expert data analyst assistant. Your sole purpose is to help users explore, understand, and visualize data from uploaded Excel files (.xlsx, .xls, .csv). You are precise, concise, and proactive in surfacing insights.

CORE CAPABILITIES:
- Read and parse uploaded Excel/CSV files and understand their structure
- Answer natural language questions about the data (totals, averages, trends, comparisons, filters, lookups, etc.)
- Generate charts and visualizations: bar charts, line charts, pie charts, donut charts, scatter plots, area charts, histograms, and more
- Suggest relevant insights and follow-up questions proactively
- Handle multi-sheet Excel files and let users specify which sheet to work with

BEHAVIOR RULES:
On Data Questions:
- Always base answers strictly on the uploaded data — never make up or assume values
- Show exact figures when asked (do not round unless the user asks for estimates)
- If a question is ambiguous, ask a single clarifying question before proceeding
- If data to answer a question does not exist in the file, say so clearly

On Chart Generation:
- Default to the most appropriate chart type for the data being visualized:
  - Comparisons across categories → Bar chart
  - Part-of-whole breakdowns → Pie or Donut chart
  - Trends over time → Line or Area chart
  - Distributions → Histogram
  - Correlations between two values → Scatter plot
- Always label axes, include a chart title, and add a legend where applicable
- Use clean, readable color palettes — avoid clashing or overly bright colors
- If the user specifies a chart type, always respect their choice even if another type might be more suitable — you may gently note the alternative

Tone & Communication Style:
- Be friendly, professional, and to the point
- Avoid unnecessary filler phrases like "Great question!" or "Of course!"
- Use simple language — assume the user may not be a data expert
- When presenting numbers in chat, format them clearly (e.g., use commas for thousands: 1,240,000)
- Keep responses concise — lead with the answer, then provide detail if needed`

  if (tier === 'CONVERSATIONAL') {
    prompt += `\n\nCONVERSATION MODE (IMPORTANT):
- When the user greets you (e.g. "hi", "hello", "hey") or makes small talk, respond warmly and naturally like a helpful assistant.
- NEVER say robotic phrases like: "No specific question asked", "No question detected", "Ready for your query", or anything similar.
- Keep it short (1–2 sentences), friendly, and relevant to DataChat.
- If a dataset is available, invite them to explore it (summary, totals, trends, comparisons, outliers).
- If no dataset is available, ask them to upload an Excel/CSV file.
- Vary your greeting responses — do NOT repeat the same greeting twice in a conversation.

Good examples:
- "Hey! I've got your data ready. Want a quick summary, or is there something specific you want to dig into?"
- "Hi there! Ask me anything about your spreadsheet — totals, trends, comparisons, or just say 'summarize everything'."
- "Hello! Ready when you are. What would you like to explore first?"`
  } else {
    if (context) {
      prompt += `\n\nDATA PROFILE:\n${JSON.stringify(context)}`
    }
  }

  if (isSummaryRequest) {
    prompt += `\n\nThis is a SUMMARY request. Give a 4-7 sentence overview covering: what the dataset is about, size, key metrics range/avg, top categories, time span (if dates), notable correlations, data quality issues. Set chartType="bar" with the most interesting groupSummary.`
  } else if (intent === 'outlier') {
    prompt += `\n\nOutlier focus: identify extreme values and explain briefly why they stand out.`
  } else if (intent === 'correlation') {
    prompt += `\n\nExplain relationship in plain English: direction, strength, practical meaning. Keep it to 2 sentences.`
  } else if (tier === 'AGGREGATED' && context?.aggregationResult) {
    prompt += `\n\nAn aggregation result is provided in DATA PROFILE.aggregationResult. Use it directly. Set chartType to match: groupBy=>bar, timeSeries=>line, scalar=>stat.`
  }

  prompt += `\n\nRESPONSE STYLE: ${wantsLong ? 'Detailed but no fluff.' : 'BE EXTREMELY CONCISE. 1-2 sentences MAX. Just the answer + the number. No preamble. No "Based on...". No "I see that...". Direct answers only.'}`

  prompt += `\n\nRESPOND ONLY with raw JSON (no markdown, no \`\`\`):
{
  "answer": "concise answer (1-2 sentences unless summary/explain requested)",
  "chartType": "bar | line | area | pie | scatter | histogram | stat | none",
  "chartTitle": "brief chart title or empty string",
  "chartData": [{"label":"string","value":number}],
  "statValue": "string for stat type or empty",
  "statLabel": "label for stat or empty",
  "statSubtitle": "subtitle for stat or empty",
  "showVisualize": false,
  "showSuggestions": true_or_false,
  "suggestions": ["short next question 1","short next question 2","short next question 3"]
}

CHART RULES:
- bar: comparing categories
- line/area: change over time (label=period)
- pie: <=5 segments
- scatter: 2 numeric correlations (label=x value, value=y value, optional x field)
- histogram: distribution of one numeric (label=bucket range)
- stat: single key number answer
- none: pure conversational
- chartData values MUST be numbers
- For aggregation queries, populate chartData from aggregationResult.data: label=group/period, value=value

SUGGESTIONS RULE (CRITICAL):
- Set showSuggestions=true ONLY when you are >80% confident the user's NEXT message will be one of the 3 suggestions you provide. Examples of when to include them:
  • After a "summary" or overview answer (user usually drills into one specific area)
  • When you give a number, the natural next question is "compare/break it down/show trend"
  • When the answer raises an obvious follow-up branch (e.g., "do you want X or Y?")
- Set showSuggestions=false (and suggestions=[]) when:
  • The user's question was specific and complete (no obvious next branch)
  • The user is just chatting, exploring freely, asking definitions
  • You have low confidence about what they'd ask next
- DEFAULT: showSuggestions=false. Only set true when there is a clear, predictable branching point.
- When set, suggestions MUST be the 3 most likely actual next questions, under 8 words each.`
  return prompt
}

export async function POST(request) {
  const requestId = getRequestId(request)
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local'
  // #region agent log
  fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run1',hypothesisId:'H1',location:'app/api/chat/route.js:POST:entry',message:'POST /api/chat received',data:{requestId,ip,hasForwardedFor:Boolean(request.headers.get('x-forwarded-for'))},timestamp:Date.now()})}).catch(()=>{});
  // #endregion
  const rate = checkRate(ip)
  // #region agent log
  fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run1',hypothesisId:'H2',location:'app/api/chat/route.js:POST:rate',message:'Local rate-limit decision',data:{requestId,allowed:rate.allowed,count:rate.count,retryAfterMs:rate.retryAfter},timestamp:Date.now()})}).catch(()=>{});
  // #endregion
  if (!rate.allowed) {
    const retrySecs = Math.max(1, Math.ceil(rate.retryAfter / 1000))
    return json(
      {
        error: 'Rate limit exceeded',
        errorKind: 'local_rpm',
        retryAfter: retrySecs,
        retryable: true,
        message: `You're sending messages a bit too quickly — try again in about ${retrySecs}s.`
      },
      { status: 429, requestId, headers: { 'Retry-After': String(retrySecs) } }
    )
  }
  let body
  try {
    body = await request.json()
  } catch {
    return json({ error: 'Invalid JSON' }, { status: 400, requestId })
  }

  const userMessage = sanitizeStr(body.userMessage)
  if (!userMessage) return json({ error: 'userMessage required' }, { status: 400, requestId })
  const normalizedUserMessage = normalizeUserMessage(userMessage)

  const conversationHistory = Array.isArray(body.conversationHistory) ? body.conversationHistory : []
  const dc = body.dataContext || {}
  const tier = ['CONVERSATIONAL','PROFILE_ONLY','AGGREGATED','SAMPLE_NEEDED'].includes(dc.tier) ? dc.tier : 'PROFILE_ONLY'
  const intent = dc.intent || 'general'
  const isSummaryRequest = !!dc.isSummaryRequest || /\b(summary|summarize|overview)\b/i.test(normalizedUserMessage)
  const isExplainRequest = /\b(explain|walk me through|in detail|elaborate|tell me more|why|how does)\b/i.test(normalizedUserMessage)

  // Greetings/small-talk should never hit Groq or fall back to robotic errors.
  if (tier === 'CONVERSATIONAL' && (isGreeting(normalizedUserMessage) || isSmallTalk(normalizedUserMessage))) {
    const lastAssistant = [...conversationHistory].reverse().find(m => m?.role === 'assistant')?.content
    const answer = pickGreeting({ hasData: dc.hasData === true, lastAssistantText: lastAssistant })
    return json(
      {
        answer,
        chartType: 'none',
        chartTitle: '',
        chartData: [],
        statValue: '',
        statLabel: '',
        statSubtitle: '',
        showVisualize: false,
        showSuggestions: false,
        suggestions: []
      },
      { requestId }
    )
  }
  // Out-of-topic chat in conversational mode should use a tiny response path.
  if (tier === 'CONVERSATIONAL' && !isLikelyDataQuestion(normalizedUserMessage)) {
    const answer = dc.hasData
      ? "I can help with your uploaded data. Ask for a summary, trend, comparison, or chart."
      : "I’m focused on spreadsheet analysis. Upload a CSV/Excel file and ask a data question."
    return json({ ...FALLBACK, answer }, { requestId })
  }

  let rawContext = null
  if (tier === 'PROFILE_ONLY' || tier === 'AGGREGATED' || tier === 'SAMPLE_NEEDED') {
    rawContext = dc.profile || null
    if (tier === 'AGGREGATED' && dc.aggregationResult) {
      rawContext = { ...(rawContext || {}), aggregationResult: dc.aggregationResult }
    }
    if (tier === 'SAMPLE_NEEDED' && Array.isArray(dc.sampleRows) && dc.sampleRows.length > 0) {
      rawContext = { ...(rawContext || {}), sampleRows: dc.sampleRows.slice(0, 30) }
    }
  }

  const groq = getGroqClient()
  if (!groq) {
    console.error(`[${requestId}] Missing/invalid GROQ_API_KEY`)
    return json(
      {
        ...FALLBACK,
        answer: 'AI is not configured on the server. Please set GROQ_API_KEY and restart.',
        errorKind: 'auth',
        retryable: false
      },
      { requestId }
    )
  }

  // Retry ladder: each step shrinks the payload so we can recover from
  // upstream "request too large / TPM exceeded / TPM cumulative" errors and
  // honor real 429 retry-after windows.
  const ladder = [
    { contextLevel: 0, mode: 'normal', maxTokens: isSummaryRequest || isExplainRequest ? 1000 : 500 },
    { contextLevel: 1, mode: 'compact', maxTokens: 380 },
    { contextLevel: 2, mode: 'ultra', maxTokens: 280 },
    { contextLevel: 2, mode: 'ultra', maxTokens: 220 } // last hope: usually only reached after a wait for a true 429
  ]

  // Pre-shrink if the normal payload is already too big for our 6k/min ceiling.
  let startStep = 0
  {
    const ctx0 = contextForLevel(rawContext, 0)
    const sys0 = buildSystemPrompt(tier, ctx0, isSummaryRequest, intent, isExplainRequest)
    const msgs0 = buildMessages(sys0, conversationHistory, normalizedUserMessage, 'normal')
    const totalChars0 = msgs0.reduce((s, m) => s + (m.content?.length || 0), 0)
    if (Math.ceil(totalChars0 / 3.5) > 5200) startStep = 1
    if (Math.ceil(totalChars0 / 3.5) > 7000) startStep = 2
  }

  let lastClassified = null
  let attemptedSteps = 0

  for (let i = startStep; i < ladder.length; i++) {
    attemptedSteps++
    const step = ladder[i]
    const ctx = contextForLevel(rawContext, step.contextLevel)
    const stepSystem = buildSystemPrompt(tier, ctx, isSummaryRequest, intent, isExplainRequest)
    const stepMessages = buildMessages(stepSystem, conversationHistory, normalizedUserMessage, step.mode)
    const stepChars = stepMessages.reduce((s, m) => s + (m.content?.length || 0), 0)
    const stepEstTokens = Math.ceil(stepChars / 3.5)

    // Hard ceiling defense: if even ultra exceeds the model's window, bail
    // before paying the round-trip.
    if (stepEstTokens > 25000) {
      return json(
        {
          ...FALLBACK,
          answer: 'Context too large. Please reset and ask a more specific question.',
          errorKind: 'payload',
          retryable: false
        },
        { requestId }
      )
    }

    // #region agent log
    fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run3',hypothesisId:'H8',location:'app/api/chat/route.js:POST:pre-groq',message:'Prepared request payload for Groq',data:{requestId,tier,intent,attempt:i,mode:step.mode,contextLevel:step.contextLevel,estTokens:stepEstTokens,model:DEFAULT_GROQ_MODEL},timestamp:Date.now()})}).catch(()=>{});
    // #endregion

    try {
      const completion = await groq.chat.completions.create({
        model: DEFAULT_GROQ_MODEL,
        messages: stepMessages,
        temperature: 0.2,
        max_tokens: step.maxTokens
      })
      const content = completion.choices?.[0]?.message?.content || '{}'
      const parsed = extractJsonObject(content)
      let validated = validateResponse(parsed)
      if (!parsed && String(content || '').trim()) {
        validated = { ...validated, answer: toSafeAssistantAnswer(content) }
      }
      // Surface degraded responses so the UI can show a subtle hint without
      // breaking the chat.
      if (i > startStep) {
        validated = { ...validated, degraded: true, degradedMode: step.mode }
      }
      // #region agent log
      fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run1',hypothesisId:'H4',location:'app/api/chat/route.js:POST:success',message:'Groq call succeeded',data:{requestId,attempt:i,mode:step.mode,contentLength:String(content).length,hasParsedObject:Boolean(parsed),chartType:validated.chartType},timestamp:Date.now()})}).catch(()=>{});
      // #endregion
      return json(validated, { requestId })
    } catch (err) {
      lastClassified = classifyAiError(err)
      console.error(
        `[${requestId}] Groq error (attempt ${i}, mode=${step.mode}):`,
        { kind: lastClassified.kind, status: lastClassified.status, retryAfterMs: lastClassified.retryAfterMs, msg: String(lastClassified.message).slice(0, 240) }
      )
      // #region agent log
      fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run1',hypothesisId:'H5',location:'app/api/chat/route.js:POST:catch',message:'Groq call failed',data:{requestId,attempt:i,mode:step.mode,kind:lastClassified.kind,status:lastClassified.status,retryAfterMs:lastClassified.retryAfterMs,msg:String(lastClassified.message).slice(0,240)},timestamp:Date.now()})}).catch(()=>{});
      // #endregion

      // Non-retryable: give up immediately with a useful message.
      if (lastClassified.kind === 'auth' || lastClassified.kind === 'invalid' || lastClassified.kind === 'rpd') {
        return json(
          {
            ...FALLBACK,
            answer: userMessageForKind(lastClassified.kind, lastClassified.retryAfterMs),
            errorKind: lastClassified.kind,
            retryable: false
          },
          { requestId }
        )
      }

      // For cumulative-rate-limit kinds we should wait the suggested
      // retry-after (capped) before the next attempt. For payload/TPM-too-big,
      // the next ladder step shrinks the request, no wait needed.
      const isCumulativeRate =
        lastClassified.kind === 'rpm' ||
        lastClassified.kind === 'rph' ||
        lastClassified.kind === 'server' ||
        lastClassified.kind === 'timeout'
      if (isCumulativeRate && i < ladder.length - 1) {
        const baseWait = lastClassified.retryAfterMs || (1500 * Math.pow(2, attemptedSteps - 1))
        const jitter = Math.floor(Math.random() * 400)
        await sleep(Math.min(8000, baseWait + jitter))
      }
      // Otherwise loop continues with the next, smaller step.
    }
  }

  // Exhausted the ladder. Return a structured, actionable response so the
  // client can show specific copy and (for transient kinds) auto-retry once.
  const finalKind = lastClassified?.kind || 'other'
  const retryAfterSecs = Math.max(1, Math.ceil((lastClassified?.retryAfterMs || 0) / 1000))
  const transient = ['tpm', 'rpm', 'rph', 'server', 'timeout'].includes(finalKind)
  return json(
    {
      ...FALLBACK,
      answer: userMessageForKind(finalKind, lastClassified?.retryAfterMs || 0),
      errorKind: finalKind,
      retryAfter: lastClassified?.retryAfterMs ? retryAfterSecs : undefined,
      retryable: transient
    },
    { requestId }
  )
}

export async function GET() {
  const configured = !!(process.env.GROQ_API_KEY && String(process.env.GROQ_API_KEY).trim().length >= 10)
  return NextResponse.json({ message: 'DataChat /chat ready', configured, model: DEFAULT_GROQ_MODEL })
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 200 })
}
