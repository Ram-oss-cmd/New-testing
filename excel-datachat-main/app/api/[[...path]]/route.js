import { NextResponse } from 'next/server'
import Groq from 'groq-sdk'

export const runtime = 'nodejs'

const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.1-70b-versatile'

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
  return new Groq({ apiKey, timeout: 30000 })
}

function extractJsonObject(text) {
  if (typeof text !== 'string') return null
  try { return JSON.parse(text) } catch {}
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch { return null }
}

// Simple in-memory rate limit (per ip per minute)
const rateMap = new Map()
function checkRate(ip) {
  const now = Date.now()
  const ent = rateMap.get(ip)
  if (!ent || now > ent.resetAt) {
    rateMap.set(ip, { count: 1, resetAt: now + 60000 })
    return { allowed: true }
  }
  if (ent.count >= 30) return { allowed: false, retryAfter: ent.resetAt - now }
  ent.count++
  return { allowed: true }
}

const FALLBACK = {
  answer: "I had trouble processing that. Could you rephrase your question?",
  chartType: 'none', chartTitle: '', chartData: [],
  statValue: '', statLabel: '', statSubtitle: '',
  showVisualize: false,
  suggestions: ['Try asking about totals or averages', 'Ask for a summary of the data']
}

function sanitizeStr(s) {
  if (typeof s !== 'string') return ''
  return s.replace(/<[^>]*>/g, '').slice(0, 2000)
}

function validateResponse(r) {
  if (!r || typeof r !== 'object') return FALLBACK
  const out = {
    answer: typeof r.answer === 'string' ? r.answer : FALLBACK.answer,
    chartType: ['bar','line','pie','stat','none'].includes(r.chartType) ? r.chartType : 'none',
    chartTitle: typeof r.chartTitle === 'string' ? r.chartTitle : '',
    chartData: [],
    statValue: typeof r.statValue === 'string' ? r.statValue : (r.statValue != null ? String(r.statValue) : ''),
    statLabel: typeof r.statLabel === 'string' ? r.statLabel : '',
    statSubtitle: typeof r.statSubtitle === 'string' ? r.statSubtitle : '',
    showVisualize: !!r.showVisualize,
    suggestions: Array.isArray(r.suggestions) ? r.suggestions.filter(s => typeof s === 'string').slice(0, 3) : []
  }
  if (Array.isArray(r.chartData)) {
    out.chartData = r.chartData.map(d => {
      if (!d || typeof d !== 'object') return null
      const label = typeof d.label === 'string' ? d.label : (d.label != null ? String(d.label) : '')
      const v = parseFloat(d.value)
      if (!label || !Number.isFinite(v)) return null
      return { label, value: v }
    }).filter(Boolean)
  }
  if (out.chartType !== 'stat' && out.chartType !== 'none' && out.chartData.length === 0) {
    out.chartType = 'none'
  }
  if (out.chartType === 'pie' && out.chartData.length > 5) out.chartType = 'bar'
  return out
}

function compressHistory(messages, maxFull = 6, maxCompressed = 8) {
  const reversed = [...(messages||[])].reverse()
  const out = []
  reversed.forEach((msg, i) => {
    if (i < maxFull) {
      out.unshift({ role: msg.role, content: String(msg.content || '').slice(0, 4000) })
    } else if (i < maxFull + maxCompressed) {
      if (msg.role === 'user') {
        out.unshift({ role: 'user', content: String(msg.content || '').slice(0, 500) })
      } else {
        const summary = `[Prior answer about: ${(msg.chartTitle || String(msg.content||'').slice(0, 80))}]`
        out.unshift({ role: 'assistant', content: summary })
      }
    }
  })
  return out
}

function buildSystemPrompt(tier, context, isSummaryRequest, intent) {
  let prompt = `You are DataChat, an expert data analyst AI. You analyze spreadsheet data and answer questions accurately based ONLY on the statistical data profile provided. You never guess, hallucinate, or invent numbers. If you cannot answer from the provided data, say so clearly.`

  if (tier !== 'CONVERSATIONAL' && context) {
    prompt += `\n\nYou have been given a statistical profile of the user's uploaded dataset. Use this profile to answer the user's question accurately.\n\nDATA PROFILE:\n${JSON.stringify(context)}\n`
    const sampled = context.sheets && context.sheets.some(s => s.sampled)
    if (sampled) {
      prompt += `\nNote: The dataset is large. Statistics are based on a representative sample. Qualify your answers as estimates, not exact figures.`
    }
  }

  if (isSummaryRequest) {
    prompt += `\n\nThis is a full dataset summary request. Use ONLY the statistical profile provided — do not ask for more data. Cover: (1) what the dataset appears to be about (infer from column names and value ranges), (2) size: rows and columns, (3) key numeric metrics: range, average, distribution shape, (4) key categorical breakdowns: top categories and proportions, (5) time coverage if dates exist, (6) notable patterns from correlations and skew, (7) data quality (mention any column with > 1% nulls). Keep it conversational and under 250 words. Synthesize — don't list raw numbers from every column. Set chartType to 'bar' showing the most interesting groupSummary.`
  } else if (intent === 'outlier') {
    prompt += `\n\nFocus on identifying the most extreme values and explaining why they stand out statistically.`
  } else if (intent === 'correlation') {
    prompt += `\n\nExplain the relationship in plain English a non-statistician can understand. Include direction, strength, and a practical interpretation.`
  } else if (intent === 'filter' || tier === 'SAMPLE_NEEDED') {
    prompt += `\n\nYou were given a small set of representative rows. Describe what you see in these rows.`
  } else if (tier === 'AGGREGATED') {
    prompt += `\n\nYou were given a pre-computed aggregation result. Use it directly to answer.`
  }

  prompt += `\n\nYou MUST respond ONLY with a valid raw JSON object matching this exact schema. No markdown, no backticks, no preamble:

{
  "answer": "your plain-English answer — no markdown, no bullet points, clear sentences (1–4 sentences)",
  "chartType": "bar | line | pie | stat | none",
  "chartTitle": "descriptive title for the chart, or empty string",
  "chartData": [{ "label": "string", "value": number }],
  "statValue": "the big number if chartType is stat, else empty string",
  "statLabel": "label above the number if chartType is stat, else empty string",
  "statSubtitle": "subtitle below if chartType is stat, else empty string",
  "showVisualize": true_or_false,
  "suggestions": ["follow-up question 1", "follow-up question 2", "follow-up question 3"]
}

Rules:
- bar: comparing values across categories
- line: values changing over time — always put time on label axis
- pie: ONLY when 5 or fewer segments — use bar if more
- stat: a single key number answer
- none: conversational answers with no visualization
- chartData: always a JSON array (empty [] if no chart). All value fields must be NUMBERS, never strings.
- suggestions: 2–3 natural follow-up questions, empty array [] if none fit.
- Never return data that was not in the provided profile/aggregation.`
  return prompt
}

async function handleChat(request) {
  const requestId = getRequestId(request)
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local'
  // #region agent log
  fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run1',hypothesisId:'H1',location:'app/api/[[...path]]/route.js:handleChat:entry',message:'Catch-all chat route received request',data:{requestId,ip},timestamp:Date.now()})}).catch(()=>{});
  // #endregion
  const rate = checkRate(ip)
  if (!rate.allowed) {
    return json(
      { error: 'Rate limit exceeded' },
      { status: 429, requestId, headers: { 'Retry-After': String(Math.ceil(rate.retryAfter / 1000)) } }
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

  const conversationHistory = Array.isArray(body.conversationHistory) ? body.conversationHistory : []
  const dc = body.dataContext || {}
  const tier = ['CONVERSATIONAL','PROFILE_ONLY','AGGREGATED','SAMPLE_NEEDED'].includes(dc.tier) ? dc.tier : 'PROFILE_ONLY'
  const intent = dc.intent || 'general'
  const isSummaryRequest = !!dc.isSummaryRequest

  // Build context object that goes into system prompt
  let context = null
  if (tier === 'PROFILE_ONLY' || tier === 'AGGREGATED' || tier === 'SAMPLE_NEEDED') {
    context = dc.profile || null
    if (tier === 'AGGREGATED' && dc.aggregationResult) {
      context = { ...(context || {}), aggregationResult: dc.aggregationResult }
    }
    if (tier === 'SAMPLE_NEEDED' && Array.isArray(dc.sampleRows) && dc.sampleRows.length > 0) {
      context = { ...(context || {}), sampleRows: dc.sampleRows.slice(0, 50) }
    }
  }

  const system = buildSystemPrompt(tier, context, isSummaryRequest, intent)
  const compressed = compressHistory(conversationHistory)
  const messages = [
    { role: 'system', content: system },
    ...compressed,
    { role: 'user', content: userMessage }
  ]

  const totalChars = messages.reduce((s,m) => s + (m.content?.length || 0), 0)
  const estTokens = Math.ceil(totalChars / 3.5)
  if (estTokens > 25000) {
    return json(
      { ...FALLBACK, answer: "The context is too large. Please reset and ask a more specific question." },
      { requestId }
    )
  }

  try {
    const groq = getGroqClient()
    if (!groq) {
      console.error(`[${requestId}] Missing/invalid GROQ_API_KEY`)
      return json(
        { ...FALLBACK, answer: 'AI is not configured on the server. Please set GROQ_API_KEY and restart.' },
        { requestId }
      )
    }
    const completion = await groq.chat.completions.create({
      model: DEFAULT_GROQ_MODEL,
      messages,
      temperature: 0.3,
      max_tokens: 1500,
      // Avoid hard-depending on response_format: some models/providers reject it.
    })
    const content = completion.choices?.[0]?.message?.content || '{}'
    const parsed = extractJsonObject(content)
    const validated = validateResponse(parsed)
    return json(validated, { requestId })
  } catch (err) {
    const msg = err?.message || String(err)
    const status = err?.status || err?.response?.status
    const code = err?.code || err?.error?.code
    // #region agent log
    fetch('http://127.0.0.1:7304/ingest/47cec5f2-04af-4f3f-87cf-31962a9a38a7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'18e5cd'},body:JSON.stringify({sessionId:'18e5cd',runId:'run1',hypothesisId:'H5',location:'app/api/[[...path]]/route.js:handleChat:catch',message:'Catch-all route Groq failure',data:{requestId,status:status||null,code:code||null,msg:String(msg).slice(0,240)},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    console.error(`[${requestId}] Groq error:`, { msg, status, code })

    if (String(status) === '400' || msg.includes('400') || msg.toLowerCase().includes('invalid')) {
      return json(
        {
          ...FALLBACK,
          answer:
            "The AI request was rejected (likely an invalid model name or unsupported request format). Check GROQ_MODEL (or use a known Groq model like llama-3.1-70b-versatile)."
        },
        { requestId }
      )
    }
    return json({ ...FALLBACK, answer: "The AI service had a hiccup. Please try again." }, { requestId })
  }
}

export async function POST(request, { params }) {
  const path = (params?.path || []).join('/')
  if (path === 'chat') return handleChat(request)
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}
export async function GET(request, { params }) {
  const path = (params?.path || []).join('/')
  if (!path || path === '') {
    const configured = !!(process.env.GROQ_API_KEY && String(process.env.GROQ_API_KEY).trim().length >= 10)
    return NextResponse.json({ message: 'DataChat API ready', configured, model: DEFAULT_GROQ_MODEL })
  }
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 200 })
}
