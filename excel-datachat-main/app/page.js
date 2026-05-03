'use client'

import { useEffect, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  Paperclip, ArrowUp, BarChart2, TrendingUp, Search, Sparkles,
  X, FileSpreadsheet, Check, ArrowRight, RotateCcw, BarChart3,
  PlusCircle, MessageSquare, Trash2, Menu, Settings, Share2, Mic, Database, 
  Edit2, Save, X as XIcon
} from 'lucide-react'
import { buildSheetProfile, stratifiedSample } from '@/lib/datachat/profile'
import { routeQuestion, buildContext, runAggregation, runFilterSample } from '@/lib/datachat/router'
import { compressConversationHistory } from '@/lib/datachat/conversation'
import ChartRenderer from '@/components/datachat/ChartRenderer'

const STATE_HOME = 'home'
const STATE_PROCESSING = 'processing'
const STATE_SHEETS = 'sheets'
const STATE_CHAT = 'chat'

const SUGGESTIONS = [
  { icon: BarChart2, title: 'Top performing categories', subtitle: 'See which segments drive the most value', q: 'Which categories drive the most revenue?' },
  { icon: TrendingUp, title: 'Trends over time', subtitle: 'Chart how metrics change week to week', q: 'Show me the trend over time' },
  { icon: Search, title: 'Find outliers', subtitle: 'Spot unusual rows or anomalies in your data', q: 'Find the most unusual entries in the data' },
  { icon: Sparkles, title: 'Full dataset summary', subtitle: 'Get a plain-English overview of everything', q: 'Give me a full summary of this dataset' }
]

const SESSIONS_KEY = 'datachat_sessions_v2'

function isDangerousKey(key) {
  return key === '__proto__' || key === 'prototype' || key === 'constructor'
}

function safeCellToString(v) {
  if (v === null || v === undefined) return ''
  const s = String(v).replace(/\s+/g, ' ').trim()
  return s.slice(0, 120)
}

function safeSheetToRows(sheet) {
  // Use header:1 (array-of-arrays) then map to safe objects.
  // This prevents prototype pollution when headers contain "__proto__" etc.
  const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true })
  if (!Array.isArray(aoa) || aoa.length === 0) return []

  const headerRow = aoa[0] || []
  const headers = headerRow.map((h, idx) => {
    let key = safeCellToString(h) || `Column ${idx + 1}`
    if (isDangerousKey(key)) key = `_${key}`
    return key
  })

  const out = []
  for (let i = 1; i < aoa.length; i++) {
    const rowArr = aoa[i]
    if (!Array.isArray(rowArr)) continue
    const obj = Object.create(null)
    for (let j = 0; j < headers.length; j++) {
      const k = headers[j]
      if (isDangerousKey(k)) continue
      obj[k] = rowArr[j] ?? null
    }
    out.push(obj)
  }
  return out
}

function classifySize(bytes) {
  if (bytes <= 2 * 1024 * 1024) return 'FULL'
  if (bytes <= 10 * 1024 * 1024) return 'SMART'
  if (bytes <= 50 * 1024 * 1024) return 'PROFILE'
  return 'SAMPLE'
}

function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36) }

// Generate a descriptive chat name based on file content
function generateChatName(filename, profile, firstQuestion) {
  if (firstQuestion && firstQuestion.length > 0) {
    // Use the first question as a base, but truncate if too long
    const question = firstQuestion.replace(/^[?!.]/, '').trim()
    if (question.length <= 40) {
      return question.charAt(0).toUpperCase() + question.slice(1)
    }
    return question.slice(0, 40) + '...'
  }
  
  // Generate name based on file and data characteristics
  const baseName = filename.replace(/\.(xlsx|xls|csv)$/i, '')
  if (profile) {
    const cols = profile.columns || []
    const numericCols = cols.filter(c => c.type === 'numeric')
    const categoricalCols = cols.filter(c => c.type === 'categorical')
    
    if (numericCols.length > 0 && categoricalCols.length > 0) {
      return `${baseName} - ${numericCols[0].name} Analysis`
    } else if (numericCols.length > 0) {
      return `${baseName} - ${numericCols[0].name} Data`
    } else if (categoricalCols.length > 0) {
      return `${baseName} - ${categoricalCols[0].name} Overview`
    }
  }
  
  return baseName
}

// Generate dynamic placeholder based on data profile
function generateDynamicPlaceholder(profile, filename) {
  if (!profile || !profile.columns) return 'Ask anything about your data...'
  
  const cols = profile.columns
  const numericCols = cols.filter(c => c.type === 'numeric')
  const categoricalCols = cols.filter(c => c.type === 'categorical')
  const dateCols = cols.filter(c => c.type === 'date')
  
  const placeholders = []
  
  if (numericCols.length > 0) {
    const col = numericCols[0].name
    placeholders.push(`What's the average ${col.toLowerCase()}?`)
    placeholders.push(`Show me the top ${col.toLowerCase()} values`)
  }
  
  if (categoricalCols.length > 0) {
    const col = categoricalCols[0].name
    placeholders.push(`How many items by ${col.toLowerCase()}?`)
    placeholders.push(`Break down data by ${col.toLowerCase()}`)
  }
  
  if (dateCols.length > 0) {
    placeholders.push(`What's the trend over time?`)
    placeholders.push(`Compare ${dateCols[0].name.toLowerCase()} periods`)
  }
  
  if (placeholders.length === 0) {
    placeholders.push(`Analyze ${filename || 'this data'}`)
    placeholders.push(`Give me an overview`)
  }
  
  // Return a random placeholder
  return placeholders[Math.floor(Math.random() * placeholders.length)]
}

// Group sessions by date
function groupSessionsByDate(sessions) {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const lastWeek = new Date(today)
  lastWeek.setDate(lastWeek.getDate() - 7)
  const lastMonth = new Date(today)
  lastMonth.setMonth(lastMonth.getMonth() - 1)

  const groups = {
    today: [],
    yesterday: [],
    last7Days: [],
    last30Days: [],
    older: []
  }

  sessions.forEach(session => {
    const sessionDate = new Date(session.createdAt)
    if (sessionDate >= today) {
      groups.today.push(session)
    } else if (sessionDate >= yesterday) {
      groups.yesterday.push(session)
    } else if (sessionDate >= lastWeek) {
      groups.last7Days.push(session)
    } else if (sessionDate >= lastMonth) {
      groups.last30Days.push(session)
    } else {
      groups.older.push(session)
    }
  })

  return groups
}

// Helper function to render a session item
function renderSessionItem(s, activeId, editingSessionId, editingSessionName, onSelectSession, onStartEditing, onDeleteSession, setEditingSessionName, onSaveEdit, onCancelEdit) {
  return (
    <div key={s.id}
      onClick={() => editingSessionId !== s.id && onSelectSession(s)}
      className={`group flex items-start gap-2.5 px-3 py-2.5 rounded-xl cursor-pointer transition-all ${activeId === s.id ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
      style={activeId === s.id ? { borderLeft: '2px solid #4F8EF7' } : {}}>
      <MessageSquare size={14} className="text-[#6b7280] mt-0.5 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        {editingSessionId === s.id ? (
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={editingSessionName}
              onChange={(e) => setEditingSessionName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSaveEdit()
                if (e.key === 'Escape') onCancelEdit()
              }}
              className="flex-1 bg-transparent outline-none text-[13px] text-gray-900 border-b border-[#4F8EF7] px-1"
              autoFocus
              onClick={(e) => e.stopPropagation()}
            />
            <button onClick={(e) => { e.stopPropagation(); onSaveEdit() }} className="text-[#4F8EF7] hover:text-gray-900 transition-colors">
              <Save size={12} />
            </button>
            <button onClick={(e) => { e.stopPropagation(); onCancelEdit() }} className="text-[#6b7280] hover:text-gray-900 transition-colors">
              <XIcon size={12} />
            </button>
          </div>
        ) : (
          <>
            <div className="text-[13px] text-gray-900 truncate">{s.customName || s.firstQuestion || s.filename}</div>
            <div className="text-[11px] text-[#6b7280] truncate mt-0.5">{s.filename}</div>
          </>
        )}
      </div>
      <div className="flex items-center gap-1">
        <button onClick={(e) => { e.stopPropagation(); onStartEditing(s.id, s.customName || s.firstQuestion || s.filename) }}
          className="opacity-0 group-hover:opacity-100 text-[#6b7280] hover:text-[#4F8EF7] transition-all">
          <Edit2 size={12} />
        </button>
        <button onClick={(e) => { e.stopPropagation(); onDeleteSession(s.id) }}
          className="opacity-0 group-hover:opacity-100 text-[#6b7280] hover:text-[#ef4444] transition-all">
          <Trash2 size={12} />
        </button>
      </div>
    </div>
  )
}

// Decide chart type from aggregation result if AI returned no/poor chart
function deriveChartFromAgg(agg) {
  if (!agg) return null
  if (agg.kind === 'scalar') {
    return {
      chartType: 'stat',
      statValue: formatBig(agg.value),
      statLabel: `${agg.agg.toUpperCase()} of ${agg.metric}`,
      chartData: []
    }
  }
  if (agg.kind === 'groupBy' && Array.isArray(agg.data)) {
    return {
      chartType: 'bar',
      chartTitle: `${agg.metric} by ${agg.groupBy}`,
      chartData: agg.data.slice(0, 12).map(d => ({ label: String(d.group), value: Number(d.value) || 0 }))
    }
  }
  if (agg.kind === 'timeSeries' && Array.isArray(agg.data)) {
    return {
      chartType: 'area',
      chartTitle: `${agg.metric} over time`,
      chartData: agg.data.map(d => ({ label: String(d.period), value: Number(d.value) || 0 }))
    }
  }
  return null
}

function deriveChartFromProfileCtx(profileCtx, route) {
  // Profile context is built from the real sheet profiles (computed in browser).
  const sheet = profileCtx?.sheets?.[0]
  const gs = sheet?.groupSummaries
  if (!sheet || !Array.isArray(gs) || gs.length === 0) return null

  // Pick the most relevant summary (prefer mentioned columns).
  const mentioned = new Set(route?.mentionedColumns || [])
  const pick =
    gs.find(g => mentioned.has(g.groupBy) || mentioned.has(g.metric)) ||
    gs[0]

  if (!pick?.data || !Array.isArray(pick.data) || pick.data.length < 2) return null

  const chartData = pick.data.slice(0, 12).map(d => ({ label: String(d.group), value: Number(d.value) || 0 }))
  const usePie = chartData.length <= 5 && route?.intent === 'compare'
  return {
    chartType: usePie ? 'pie' : 'bar',
    chartTitle: `${pick.metric} by ${pick.groupBy}`,
    chartData
  }
}

function formatBig(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return ''
  const abs = Math.abs(n)
  if (abs >= 1e9) return (n/1e9).toFixed(2) + 'B'
  if (abs >= 1e6) return (n/1e6).toFixed(2) + 'M'
  if (abs >= 1e3) return (n/1e3).toFixed(2) + 'K'
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })
}

export default function App() {
  const [state, setState] = useState(STATE_HOME)
  const [uploadedFiles, setUploadedFiles] = useState([]) // [{ id, name, size }]
  const [lastUploadedFileName, setLastUploadedFileName] = useState('')
  const [sheetsData, setSheetsData] = useState([])
  const [selectedSheets, setSelectedSheets] = useState(new Set())
  const [processStatus, setProcessStatus] = useState('Reading your file...')
  const [sampledNotice, setSampledNotice] = useState(null)
  const [messages, setMessages] = useState([])
  const [pendingSuggestion, setPendingSuggestion] = useState(null)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendingMeta, setSendingMeta] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [uploadingStatus, setUploadingStatus] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sessions, setSessions] = useState([])
  const [activeSessionId, setActiveSessionId] = useState(null)
  const [editingSessionId, setEditingSessionId] = useState(null)
  const [editingSessionName, setEditingSessionName] = useState('')
  const [autoGeneratedName, setAutoGeneratedName] = useState('')
  const fileInputRef = useRef(null)
  const summaryCacheRef = useRef({})

  // Load sessions from localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SESSIONS_KEY)
      if (raw) setSessions(JSON.parse(raw))
    } catch {}
  }, [])

  const saveSession = (sess) => {
    setSessions(prev => {
      const next = [sess, ...prev.filter(s => s.id !== sess.id)].slice(0, 30)
      try { localStorage.setItem(SESSIONS_KEY, JSON.stringify(next)) } catch {}
      return next
    })
  }

  const deleteSession = (id) => {
    setSessions(prev => {
      const next = prev.filter(s => s.id !== id)
      try { localStorage.setItem(SESSIONS_KEY, JSON.stringify(next)) } catch {}
      return next
    })
    if (activeSessionId === id) reset()
  }

  const renameSession = (id, newName) => {
    setSessions(prev => {
      const next = prev.map(s => {
        if (s.id === id) {
          return { ...s, customName: newName }
        }
        return s
      })
      try { localStorage.setItem(SESSIONS_KEY, JSON.stringify(next)) } catch {}
      return next
    })
    if (activeSessionId === id) {
      // Update the current session's display name
    }
  }

  const startEditingSession = (id, currentName) => {
    setEditingSessionId(id)
    setEditingSessionName(currentName)
  }

  const saveSessionName = () => {
    if (editingSessionId && editingSessionName.trim()) {
      renameSession(editingSessionId, editingSessionName.trim())
    }
    setEditingSessionId(null)
    setEditingSessionName('')
  }

  const cancelEditingSession = () => {
    setEditingSessionId(null)
    setEditingSessionName('')
  }

  // === FILE UPLOAD ===
  const parseFileToSheets = async (f, fileId) => {
    let buffer
    buffer = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error || new Error('FileReader failed'))
      reader.readAsArrayBuffer(f)
    })
    const mode = classifySize(f.size)
    const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
    const collected = []
    let totalRows = 0
    let anySampled = false
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName]
      let rows = safeSheetToRows(sheet)
      const actualLen = rows.length
      let sampled = false, sampleSize = null
      if (mode === 'PROFILE' && rows.length > 5000) {
        rows = rows.slice(0, 5000)
      } else if (mode === 'SAMPLE' && rows.length > 3000) {
        rows = stratifiedSample(rows, 3000); sampled = true; sampleSize = rows.length; anySampled = true
      }
      const profile = buildSheetProfile(sheetName, rows)
      if (sampled) { profile.sampled = true; profile.sampleSize = sampleSize; profile.actualRowCount = actualLen }
      totalRows += actualLen
      collected.push({
        id: `${fileId}:${sheetName}`,
        fileId,
        fileName: f.name,
        name: sheetName,
        rows,
        profile,
        actualRowCount: actualLen
      })
    }
    return { collected, totalRows, anySampled }
  }

  const handleFiles = async (files, { appendToChat } = { appendToChat: false }) => {
    const list = Array.from(files || []).filter(Boolean)
    if (list.length === 0) return
    setError('')

    // Basic validation
    for (const f of list) {
      const ext = f.name.toLowerCase().split('.').pop()
      if (!['xlsx','xls','csv'].includes(ext)) {
        setError('Please upload .xlsx, .xls, or .csv files only.')
        return
      }
      if (f.size > 200 * 1024 * 1024) {
        setError('One of the files is too large (over 200MB).')
        return
      }
    }

    if (!appendToChat) {
      setState(STATE_PROCESSING)
      setProcessStatus('Reading your file...')
    } else {
      setUploading(true)
      setUploadingStatus('Reading your file…')
    }

    try {
      let allSheets = []
      let totalRowsAll = 0
      let anySampledAll = false

      for (const f of list) {
        const fileId = uid()
        setLastUploadedFileName(f.name)
        setUploadedFiles(prev => [...prev, { id: fileId, name: f.name, size: f.size }])
        if (appendToChat) {
          setMessages(prev => [...prev, { role: 'user', kind: 'file', fileName: f.name }])
          setUploadingStatus(`Processing ${f.name}…`)
        }

        const { collected, totalRows, anySampled } = await parseFileToSheets(f, fileId)
        allSheets = allSheets.concat(collected)
        totalRowsAll += totalRows
        if (anySampled) anySampledAll = true
      }

      setSheetsData(prev => appendToChat ? [...prev, ...allSheets] : allSheets)
      setSelectedSheets(prev => {
        const next = new Set(prev)
        for (const s of allSheets) next.add(s.id)
        return next
      })

      if (!appendToChat) {
        setProcessStatus(`Found ${allSheets.length} sheet${allSheets.length > 1 ? 's' : ''} · ${totalRowsAll.toLocaleString()} rows total`)
        setSampledNotice(anySampledAll ? `Large file — analysis is based on a sample for some sheets.` : null)
        setState(STATE_SHEETS)
      } else {
        setSampledNotice(anySampledAll ? `Large file — analysis is based on a sample for some sheets.` : sampledNotice)
      }
    } catch (e) {
      console.error(e)
      setError('Could not read one of the files. Make sure it is valid Excel or CSV.')
      if (!appendToChat) {
        setState(STATE_HOME)
        setSheetsData([])
        setSelectedSheets(new Set())
      }
    } finally {
      setUploading(false)
      setUploadingStatus('')
    }
  }

  const onPick = (e) => {
    const fs = e.target.files
    if (fs && fs.length) {
      const appendToChat = state === STATE_CHAT || state === STATE_SHEETS
      handleFiles(fs, { appendToChat })
    }
    e.target.value = ''
  }

  // Drag & drop
  useEffect(() => {
    const onDragOver = (e) => { e.preventDefault(); setDragging(true) }
    const onDragLeave = (e) => { if (e.target === document.body) setDragging(false) }
    const onDrop = (e) => {
      e.preventDefault(); setDragging(false)
      const fs = e.dataTransfer?.files
      if (fs && fs.length && state === STATE_HOME) handleFiles(fs, { appendToChat: false })
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [state])

  const reset = () => {
    setState(STATE_HOME); setSheetsData([])
    setSelectedSheets(new Set()); setMessages([]); setError('')
    setSampledNotice(null); setActiveSessionId(null)
    setUploadedFiles([]); setLastUploadedFileName('')
    summaryCacheRef.current = {}
  }

  const startChat = () => {
    const sels = sheetsData.filter(s => selectedSheets.has(s.id))
    if (sels.length === 0) return
    setState(STATE_CHAT)
    const colNames = []
    sels.forEach(s => {
      const cols = (s.profile.columns || []).slice(0, 6).map(c => c.name)
      colNames.push(...cols)
    })
    const totalRows = sels.reduce((sum, s) => sum + s.actualRowCount, 0)
    const totalCols = sels[0]?.profile?.columnCount || 0
    const sheetLabel = sels.map(s => `"${s.fileName}/${s.name}"`).join(', ')
    const sessId = uid()
    setActiveSessionId(sessId)
    const autoName = generateChatName(lastUploadedFileName || 'data', sels[0].profile, null)
    const firstAI = {
      role: 'assistant',
      answer: `Loaded ${sheetLabel} — ${totalRows.toLocaleString()} rows, ${totalCols} columns. Columns include ${colNames.slice(0, 5).join(', ')}.`,
      chartType: 'none', chartData: [],
      suggestions: pickInitialSuggestions(sels[0].profile),
      isFirst: true
    }
    setMessages((prev) => {
      if (prev.length) return [...prev, firstAI]
      const attachments = uploadedFiles.map(f => ({ role: 'user', kind: 'file', fileName: f.name }))
      return [...attachments, firstAI]
    })
    setAutoGeneratedName(autoName)
    if (pendingSuggestion) {
      setTimeout(() => sendMessage(pendingSuggestion), 400)
      setPendingSuggestion(null)
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))

  // Map structured error responses from /api/chat to user-friendly copy that
  // matches the kind of failure (TPM/RPM/RPH/payload/auth/server/timeout).
  const friendlyMessageForError = ({ errorKind, retryAfter, message }) => {
    if (typeof message === 'string' && message) return message
    const secs = Math.max(1, Math.ceil(retryAfter || 0))
    switch (errorKind) {
      case 'tpm':
        return retryAfter
          ? `The AI's per-minute token budget is full. I'll be ready in about ${secs}s — try again in a moment.`
          : `Your context is larger than the model's per-minute token budget. Try a shorter follow-up, or click "New Chat" to reset history.`
      case 'rpm':
      case 'local_rpm':
        return retryAfter
          ? `Sending too quickly — try again in about ${secs}s.`
          : `Sending too quickly — try again in a few seconds.`
      case 'rph':
        return `The AI's hourly request limit was reached. Try again in about ${Math.max(1, Math.ceil(secs / 60))} minute(s), or open a new chat to reset.`
      case 'rpd':
        return `The AI's daily request limit was reached. Try again tomorrow.`
      case 'payload':
        return `Your data profile is too large for a single request. Try selecting fewer sheets or asking a more focused question.`
      case 'auth':
        return `The AI service rejected the API key. Please check your configuration.`
      case 'invalid':
        return `The AI request was rejected (likely an invalid model name). Check GROQ_MODEL.`
      case 'server':
        return `The AI service is temporarily unavailable. Please try again in a moment.`
      case 'timeout':
        return `The AI took too long to respond. Please try again.`
      default:
        return `The AI service had a hiccup. Please try again.`
    }
  }

  // Performs a single POST to /api/chat. Surfaces structured errors instead of
  // throwing so the caller can decide whether to auto-retry.
  const callChatApi = async (bodyStr) => {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
      cache: 'no-store'
    })
    const requestId = resp.headers.get('x-request-id') || ''
    const headerRetry = parseFloat(resp.headers.get('retry-after') || '')
    let data = null
    try {
      data = await resp.json()
    } catch {
      return { ok: false, status: resp.status, requestId, errorKind: 'invalid_response', retryAfter: 0, retryable: false, data: null }
    }
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        requestId,
        errorKind: data?.errorKind || (resp.status === 429 ? 'rpm' : 'other'),
        retryAfter: data?.retryAfter ?? (Number.isFinite(headerRetry) ? headerRetry : 0),
        retryable: data?.retryable ?? (resp.status === 429 || resp.status >= 500),
        message: data?.message || data?.error,
        data
      }
    }
    if (data && typeof data === 'object' && data.errorKind) {
      // 200 OK but the server gracefully reports an upstream failure.
      return {
        ok: true,
        graceful: true,
        status: resp.status,
        requestId,
        errorKind: data.errorKind,
        retryAfter: data.retryAfter ?? 0,
        retryable: !!data.retryable,
        message: data.answer || data.message,
        data
      }
    }
    return { ok: true, status: resp.status, requestId, data }
  }

  const sendMessage = async (text) => {
    if (sending) return
    const userMsg = { role: 'user', content: text }
    setMessages(prev => [...prev, userMsg])
    setSending(true)

    const sels = sheetsData.filter(s => selectedSheets.has(s.id))
    const primary = sels[0]
    const route = routeQuestion(text, primary.profile)
    const isSummaryRequest = route.intent === 'summary'
    setSendingMeta({ intent: route.intent, mentionedColumns: route.mentionedColumns, sheetName: primary?.name })

    if (isSummaryRequest && summaryCacheRef.current[primary.name]) {
      const cached = summaryCacheRef.current[primary.name]
      setMessages(prev => [...prev, { role: 'assistant', ...cached, fromCache: true }])
      setSending(false)
      return
    }

    let aggregationResult = null
    let sampleRows = null
    if (route.tier === 'AGGREGATED') {
      aggregationResult = runAggregation(text, route, primary.profile, primary.rows)
    } else if (route.tier === 'SAMPLE_NEEDED') {
      const result = runFilterSample(text, route, primary.rows)
      if (result?.rows) {
        const allCols = (primary.profile.columns || []).map(c => c.name)
        const keepCols = route.mentionedColumns.length > 0 ? route.mentionedColumns : allCols.slice(0, 6)
        sampleRows = result.rows.slice(0, 25).map(r => {
          const o = {}; for (const c of keepCols) o[c] = r[c]; return o
        })
      }
    }

    let profileCtx = null
    if (route.tier !== 'CONVERSATIONAL') {
      profileCtx = buildContext(sels.map(s => s.profile), route, text)
    }

    const history = messages.map(m => ({
      role: m.role,
      content: m.role === 'user' ? m.content : (m.answer || ''),
      chartTitle: m.chartTitle
    }))
    const compressedHistory = compressConversationHistory(history)

    try {
      const bodyStr = JSON.stringify({
        userMessage: text,
        conversationHistory: compressedHistory,
        dataContext: {
          tier: route.tier,
          intent: route.intent,
          profile: profileCtx,
          aggregationResult,
          sampleRows,
          isSummaryRequest,
          hasData: true
        },
        sessionId: activeSessionId || 'session-' + Date.now()
      })

      // First attempt + at most one auto-retry when the server reports a
      // transient, retryable error (TPM cooldown, RPM, brief 5xx, timeout).
      let result = await callChatApi(bodyStr)
      const TRANSIENT_KINDS = new Set(['tpm', 'rpm', 'local_rpm', 'server', 'timeout'])
      const shouldAutoRetry =
        ((!result.ok && result.retryable) || (result.ok && result.graceful && result.retryable)) &&
        TRANSIENT_KINDS.has(result.errorKind) &&
        (result.retryAfter || 0) <= 8
      if (shouldAutoRetry) {
        const waitMs = Math.min(8000, Math.max(800, (result.retryAfter || 1.5) * 1000) + Math.floor(Math.random() * 300))
        setSendingMeta((m) => ({ ...(m || {}), retrying: true, retryInMs: waitMs }))
        await sleep(waitMs)
        result = await callChatApi(bodyStr)
      }

      if (!result.ok) {
        const friendly = friendlyMessageForError({
          errorKind: result.errorKind,
          retryAfter: result.retryAfter,
          message: undefined
        })
        const suffix = result.requestId ? ` (requestId: ${result.requestId})` : ''
        const errMsg = result.errorKind ? `${friendly}${suffix}` : (result.message || `HTTP ${result.status}`) + suffix
        const err = new Error(errMsg)
        err.errorKind = result.errorKind
        err.retryAfter = result.retryAfter
        throw err
      }

      let data = result.data

      // Skip chart derivation entirely for graceful error responses — the
      // friendly error text is the whole message.
      const isErrorResponse = !!data?.errorKind

      // Enforce "charts must come from real computed data", never model-invented numbers.
      if (!isErrorResponse && !aggregationResult) {
        const fromProfile = deriveChartFromProfileCtx(profileCtx, route)
        if (fromProfile) {
          Object.assign(data, fromProfile)
        } else {
          data.chartType = 'none'
          data.chartTitle = ''
          data.chartData = []
          data.statValue = ''
          data.statLabel = ''
          data.statSubtitle = ''
        }
      }

      // Client-side chart override: prefer real aggregation data over AI-generated
      const fromAgg = !isErrorResponse ? deriveChartFromAgg(aggregationResult) : null
      if (fromAgg) {
        // If AI didn't produce good chart data OR aggregation has more accurate data, use aggregation
        const aiHasData = Array.isArray(data.chartData) && data.chartData.length >= 2
        if (!aiHasData || data.chartType === 'none') {
          Object.assign(data, fromAgg)
        } else if (fromAgg.chartType === 'stat' && data.chartType !== 'stat') {
          Object.assign(data, fromAgg)
        } else if (fromAgg.chartType === 'bar' && data.chartType === 'bar') {
          // Use aggregation's exact data
          data.chartData = fromAgg.chartData
          if (!data.chartTitle) data.chartTitle = fromAgg.chartTitle
        }
      }

      const aiMsg = { role: 'assistant', ...data }
      const newMessages = [...messages, userMsg, aiMsg]
      setMessages(newMessages)
      if (isSummaryRequest) summaryCacheRef.current[primary.name] = data

      // Save to sessions
      if (activeSessionId) {
        const firstUserQ = newMessages.find(m => m.role === 'user')?.content || text
        const sessionName = autoGeneratedName || generateChatName(lastUploadedFileName || 'data', primary.profile, firstUserQ)
        saveSession({
          id: activeSessionId,
          filename: lastUploadedFileName || 'data',
          customName: sessionName,
          selectedSheets: [...selectedSheets],
          createdAt: Date.now(),
          firstQuestion: firstUserQ.slice(0, 80),
          messageCount: newMessages.length,
          messages: newMessages.slice(-30).map(m => ({
            role: m.role,
            content: m.role === 'user' ? m.content : (m.answer || ''),
            // Persist full assistant payload so charts/stats don't disappear when switching sessions
            answer: m.role === 'assistant' ? (m.answer || '') : undefined,
            chartType: m.role === 'assistant' ? (m.chartType || 'none') : undefined,
            chartTitle: m.role === 'assistant' ? (m.chartTitle || '') : undefined,
            chartData: m.role === 'assistant' ? (Array.isArray(m.chartData) ? m.chartData : []) : undefined,
            statValue: m.role === 'assistant' ? (m.statValue || '') : undefined,
            statLabel: m.role === 'assistant' ? (m.statLabel || '') : undefined,
            statSubtitle: m.role === 'assistant' ? (m.statSubtitle || '') : undefined,
            showVisualize: m.role === 'assistant' ? !!m.showVisualize : undefined,
            showSuggestions: m.role === 'assistant' ? (m.showSuggestions === true) : undefined,
            suggestions: m.role === 'assistant' ? (Array.isArray(m.suggestions) ? m.suggestions : []) : undefined,
            timestamp: Date.now()
          }))
        })
      }
    } catch (e) {
      console.error('Chat error:', e)
      let errorMessage
      let errorKind = e.errorKind
      let retryAfter = e.retryAfter

      if (errorKind) {
        errorMessage = friendlyMessageForError({ errorKind, retryAfter })
      } else if (e.message?.includes('Failed to fetch') || e.message?.includes('NetworkError')) {
        errorMessage = 'Network error. Please check your connection and try again.'
        errorKind = 'network'
      } else if (e.message?.includes('timeout') || e.message?.includes('ETIMEDOUT')) {
        errorMessage = 'Request timed out. Please try again.'
        errorKind = 'timeout'
      } else if (e.message?.includes('429') || e.message?.toLowerCase?.().includes('rate limit')) {
        errorMessage = 'Sending too quickly — please wait a moment and try again.'
        errorKind = 'rpm'
      } else if (e.message?.includes('401') || e.message?.includes('authentication')) {
        errorMessage = 'Authentication failed. Please check your API configuration.'
        errorKind = 'auth'
      } else if (e.message?.includes('500') || e.message?.includes('502') || e.message?.includes('503')) {
        errorMessage = 'Service temporarily unavailable. Please try again.'
        errorKind = 'server'
      } else {
        errorMessage = 'Connection error. Please try again.'
        errorKind = 'other'
      }

      setMessages(prev => [...prev, {
        role: 'assistant',
        answer: errorMessage,
        chartType: 'none',
        chartData: [],
        suggestions: [],
        errorKind,
        retryAfter
      }])
    } finally {
      setSending(false)
      setSendingMeta(null)
    }
  }

  const loadSession = (sess) => {
    // Show stored messages but disable chat (file data not stored)
    setActiveSessionId(sess.id)
    setMessages(sess.messages.map(m => ({
      role: m.role,
      ...(m.role === 'user'
        ? { content: m.content }
        : {
          answer: m.answer ?? m.content ?? '',
          chartType: m.chartType || 'none',
          chartTitle: m.chartTitle || '',
          chartData: Array.isArray(m.chartData) ? m.chartData : [],
          statValue: m.statValue || '',
          statLabel: m.statLabel || '',
          statSubtitle: m.statSubtitle || '',
          showVisualize: !!m.showVisualize,
          showSuggestions: m.showSuggestions === true,
          suggestions: Array.isArray(m.suggestions) ? m.suggestions : []
        })
    })))
    setState(STATE_CHAT)
    setSelectedSheets(new Set(sess.selectedSheets || []))
    setUploadedFiles([{ id: 'restored', name: sess.filename, size: 0 }])
    setLastUploadedFileName(sess.filename || '')
    setSheetsData([]) // empty so sending is disabled
  }

  const dataLoaded = sheetsData.length > 0

  return (
    <div className="h-screen overflow-hidden flex" style={{ background: '#ffffff' }}>
      <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" multiple onChange={onPick} className="hidden" />

      {dragging && (
        <div className="fixed inset-0 pointer-events-none z-40" style={{
          background: 'radial-gradient(circle at center, rgba(79,142,247,0.1), transparent 60%)'
        }} />
      )}

      {/* Sidebar — squeeze layout */}
      <Sidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen(!sidebarOpen)}
        sessions={sessions}
        activeId={activeSessionId}
        onNewChat={reset}
        onSelectSession={loadSession}
        onDeleteSession={deleteSession}
        onRenameSession={renameSession}
        editingSessionId={editingSessionId}
        editingSessionName={editingSessionName}
        onStartEditing={startEditingSession}
        onSaveEdit={saveSessionName}
        onCancelEdit={cancelEditingSession}
        setEditingSessionName={setEditingSessionName}
      />

      {/* Main column — shifts when sidebar opens */}
      <div className="flex-1 flex flex-col min-w-0 transition-all duration-150 ease-out">
        <TopBar
          onReset={reset}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        />

        <main className="flex-1 overflow-hidden flex flex-col min-h-0">
          {state === STATE_HOME && (
            <HomeScreen
              onUploadClick={() => fileInputRef.current?.click()}
              onSuggestion={(q) => { setPendingSuggestion(q); fileInputRef.current?.click() }}
              error={error}
            />
          )}
          {state === STATE_PROCESSING && <ProcessingCard status={processStatus} />}
          {state === STATE_SHEETS && (
            <SheetSelector
              fileName={lastUploadedFileName}
              sheets={sheetsData}
              selected={selectedSheets}
              onToggle={(id) => {
                const next = new Set(selectedSheets)
                if (next.has(id)) next.delete(id); else next.add(id)
                setSelectedSheets(next)
              }}
              onSelectAll={() => setSelectedSheets(new Set(sheetsData.map(s => s.id)))}
              onStart={startChat}
            />
          )}
          {state === STATE_CHAT && (
            <ChatScreen
              selectedNames={sheetsData.filter(s => selectedSheets.has(s.id)).map(s => `${s.fileName}/${s.name}`)}
              messages={messages}
              sending={sending}
              sendingMeta={sendingMeta}
              uploading={uploading}
              uploadingStatus={uploadingStatus}
              onSend={sendMessage}
              onChangeFile={reset}
              onUploadClick={() => fileInputRef.current?.click()}
              sampledNotice={sampledNotice}
              dataLoaded={dataLoaded}
              profile={sheetsData[0]?.profile}
              filename={lastUploadedFileName}
            />
          )}
        </main>
      </div>
    </div>
  )
}

// === SIDEBAR (squeeze layout) ===
function Sidebar({ open, onToggle, sessions, activeId, onNewChat, onSelectSession, onDeleteSession, 
  onRenameSession, editingSessionId, editingSessionName, onStartEditing, onSaveEdit, onCancelEdit, setEditingSessionName }) {
  return (
    <aside
      className="h-full flex-shrink-0 transition-all duration-150 ease-out flex flex-col"
      style={{
        width: open ? 260 : 0,
        minWidth: open ? 260 : 0,
        background: '#ffffff',
        borderRight: open ? '1px solid rgba(0,0,0,0.1)' : 'none',
        overflow: 'hidden'
      }}>
      <div className="px-4 pt-4 pb-3 flex items-center gap-2.5">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ background: 'linear-gradient(135deg, #4F8EF7, #7B6BF7)' }}>
          <BarChart3 size={18} className="text-white" />
        </div>
        <div className="font-semibold text-[16px] tracking-tight" style={{ color: '#1a1a1a' }}>
          <span style={{ color: '#1a1a1a' }}>Data</span><span style={{ color: '#4F8EF7' }}>Chat</span>
        </div>
      </div>

      <div className="px-3 pb-3">
        <button onClick={onNewChat}
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-all hover:bg-gray-800"
          style={{ background: '#000000', border: '1px solid rgba(0,0,0,0.1)', color: '#ffffff' }}>
          <PlusCircle size={16} />
          New chat
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {sessions.length === 0 && (
          <div className="px-3 py-4 text-xs text-[#9ca3af] text-center">No conversations yet</div>
        )}
        {(() => {
          const groups = groupSessionsByDate(sessions)
          return (
            <>
              {groups.today.length > 0 && (
                <>
                  <div className="px-3 mt-2 mb-1.5 text-[10px] uppercase tracking-[0.12em] text-[#9ca3af] font-semibold">Today</div>
                  {groups.today.map(s => renderSessionItem(s, activeId, editingSessionId, editingSessionName, onSelectSession, onStartEditing, onDeleteSession, setEditingSessionName, onSaveEdit, onCancelEdit))}
                </>
              )}
              {groups.yesterday.length > 0 && (
                <>
                  <div className="px-3 mt-2 mb-1.5 text-[10px] uppercase tracking-[0.12em] text-[#9ca3af] font-semibold">Yesterday</div>
                  {groups.yesterday.map(s => renderSessionItem(s, activeId, editingSessionId, editingSessionName, onSelectSession, onStartEditing, onDeleteSession, setEditingSessionName, onSaveEdit, onCancelEdit))}
                </>
              )}
              {groups.last7Days.length > 0 && (
                <>
                  <div className="px-3 mt-2 mb-1.5 text-[10px] uppercase tracking-[0.12em] text-[#9ca3af] font-semibold">Last 7 days</div>
                  {groups.last7Days.map(s => renderSessionItem(s, activeId, editingSessionId, editingSessionName, onSelectSession, onStartEditing, onDeleteSession, setEditingSessionName, onSaveEdit, onCancelEdit))}
                </>
              )}
              {groups.last30Days.length > 0 && (
                <>
                  <div className="px-3 mt-2 mb-1.5 text-[10px] uppercase tracking-[0.12em] text-[#9ca3af] font-semibold">Last 30 days</div>
                  {groups.last30Days.map(s => renderSessionItem(s, activeId, editingSessionId, editingSessionName, onSelectSession, onStartEditing, onDeleteSession, setEditingSessionName, onSaveEdit, onCancelEdit))}
                </>
              )}
              {groups.older.length > 0 && (
                <>
                  <div className="px-3 mt-2 mb-1.5 text-[10px] uppercase tracking-[0.12em] text-[#9ca3af] font-semibold">Older</div>
                  {groups.older.map(s => renderSessionItem(s, activeId, editingSessionId, editingSessionName, onSelectSession, onStartEditing, onDeleteSession, setEditingSessionName, onSaveEdit, onCancelEdit))}
                </>
              )}
            </>
          )
        })()}
      </div>

      {/* User profile section */}
      <div className="px-3 pb-3" style={{ borderTop: '1px solid rgba(0,0,0,0.1)' }}>
        <button className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-gray-50 transition-all group">
          <div className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0"
            style={{ background: 'linear-gradient(135deg, #4F8EF7, #7B6BF7)' }}>
            <span className="text-white font-semibold text-sm">U</span>
          </div>
          <div className="flex-1 text-left">
            <div className="text-gray-900 font-medium text-sm">User</div>
            <div className="text-[#6b7280] text-xs">Account settings</div>
          </div>
        </button>
      </div>
    </aside>
  )
}

// === TOP BAR ===
function TopBar({ onReset, sidebarOpen, onToggleSidebar }) {
  return (
    <div className="h-12 flex items-center justify-between px-3 sm:px-4 flex-shrink-0 relative z-10"
      style={{ borderBottom: '1px solid rgba(0,0,0,0.1)', background: 'rgba(255,255,255,0.95)', backdropFilter: 'blur(16px)' }}>
      <div className="flex items-center gap-3">
        <button onClick={onToggleSidebar}
          className="p-2 rounded-lg text-[#6b7280] hover:text-gray-900 hover:bg-gray-100 transition-all"
          title={sidebarOpen ? "Close sidebar" : "Open sidebar"}>
          <Menu size={18} />
        </button>
        {/* Logo always shown when sidebar closed; hidden when open (logo lives inside sidebar) */}
        {!sidebarOpen && (
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
              style={{ background: 'linear-gradient(135deg, #4F8EF7, #7B6BF7)', boxShadow: '0 3px 10px rgba(79,142,247,0.22)' }}>
              <BarChart3 size={16} className="text-white" />
            </div>
            <div className="font-semibold text-[15px] tracking-tight">
              <span style={{ color: '#1a1a1a' }}>Data</span><span style={{ color: '#4F8EF7' }}>Chat</span>
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button className="p-2 rounded-lg text-[#6b7280] hover:text-gray-900 hover:bg-gray-100 transition-all" title="Share">
          <Share2 size={18} />
        </button>
      </div>
    </div>
  )
}

// === HOME ===
function HomeScreen({ onUploadClick, onSuggestion, error }) {
  return (
    <div className="flex-1 overflow-y-auto flex items-center justify-center px-6 py-20" style={{ background: '#ffffff' }}>
      <div className="w-full max-w-[800px] mx-auto">
        <div className="flex flex-col items-center mb-8">
          <div className="w-16 h-16 rounded-2xl mb-5 flex items-center justify-center flex-shrink-0" style={{ background: 'linear-gradient(135deg, #4F8EF7, #7B6BF7)', boxShadow: '0 8px 32px rgba(79,142,247,0.25)' }}>
            <BarChart3 size={32} className="text-white" />
          </div>
          <div className="text-[#4F8EF7] uppercase tracking-[0.14em] text-[0.7rem] font-semibold mb-3">DataChat</div>
        </div>
        <h1 className="text-center text-gray-900 font-semibold tracking-tight" style={{ fontSize: '2.4rem', letterSpacing: '-0.02em', lineHeight: 1.1 }}>
          Ask anything about your data.
        </h1>
        <p className="text-center mt-4 mb-9" style={{ color: '#6b7280', fontSize: '1.05rem' }}>
          Upload a file, start a conversation.
        </p>

        {/* Upload bar */}
        <button
          onClick={onUploadClick}
          className="w-full flex items-center gap-3 px-5 transition-all hover:border-blue-300 group"
          style={{ height: 64, background: '#f8f9fa', border: '1px solid rgba(0,0,0,0.15)', borderRadius: 12, boxShadow: '0 4px 20px rgba(0,0,0,0.08)' }}>
          <Paperclip size={20} className="text-[#9ca3af] group-hover:text-[#4F8EF7] transition-colors" />
          <span className="flex-1 text-left text-[#6b7280] text-[15px]">Upload a file to get started...</span>
          <span className="text-xs text-[#9ca3af] mr-1 hidden sm:inline">.xlsx · .csv</span>
          <span className="w-9 h-9 rounded-lg flex items-center justify-center transition-all group-hover:scale-105"
            style={{ background: 'linear-gradient(135deg, #4F8EF7, #7B6BF7)' }}>
            <ArrowUp size={16} className="text-white" />
          </span>
        </button>

        {error && (
          <div className="mt-3 text-sm text-center" style={{ color: '#ef4444' }}>{error}</div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-9">
          {SUGGESTIONS.map((s) => {
            const Icon = s.icon
            return (
              <button key={s.title} onClick={() => onSuggestion(s.q)}
                className="text-left p-4 transition-all hover:bg-gray-50 hover:border-blue-200 active:scale-[0.98]"
                style={{ background: '#ffffff', border: '1px solid rgba(0,0,0,0.1)', borderRadius: 8 }}>
                <Icon size={16} className="text-[#4F8EF7] mb-2.5" />
                <div className="text-gray-900 font-semibold text-[0.92rem]">{s.title}</div>
                <div className="text-[#6b7280] text-[0.82rem] mt-1">{s.subtitle}</div>
              </button>
            )
          })}
        </div>

        <div className="text-center text-[#9ca3af] text-[0.78rem] mt-9">
          Excel (.xlsx, .xls) and CSV — any size — your data is processed locally in your browser
        </div>
      </div>
    </div>
  )
}

function ProcessingCard({ status }) {
  return (
    <div className="flex-1 flex items-center justify-center px-6">
      <div className="w-full max-w-[560px] mx-auto p-10 rounded-xl flex flex-col items-center gap-5"
        style={{ background: '#ffffff', border: '1px solid rgba(0,0,0,0.1)' }}>
        <div className="spinner" />
        <div className="text-gray-900 text-base">{status}</div>
      </div>
    </div>
  )
}

function SheetSelector({ fileName, sheets, selected, onToggle, onSelectAll, onStart }) {
  const total = sheets.reduce((s, sh) => s + sh.actualRowCount, 0)
  const allSelected = selected.size === sheets.length
  const selectedRows = sheets.filter(s => selected.has(s.id)).reduce((sum, s) => sum + s.actualRowCount, 0)
  return (
    <div className="flex-1 flex items-center justify-center px-6 overflow-y-auto py-8">
      <div className="w-full max-w-[600px] p-8 rounded-xl" style={{ background: '#ffffff', border: '1px solid rgba(0,0,0,0.1)' }}>
        <div className="flex items-center gap-2 mb-1.5 text-[0.82rem] text-[#6b7280]">
          <FileSpreadsheet size={14} /> {fileName || 'Uploaded file'}
        </div>
        <div className="text-gray-900 font-semibold mb-1" style={{ fontSize: '1.2rem' }}>
          Which sheets do you want to analyze?
        </div>
        <div className="text-[#6b7280] text-sm mb-5">{sheets.length} sheets · {total.toLocaleString()} total rows</div>

        <div className="flex flex-wrap gap-2 mb-5">
          {sheets.map(s => {
            const sel = selected.has(s.id)
            return (
              <button key={s.id} onClick={() => onToggle(s.id)}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm transition-all"
                style={{
                  background: sel ? '#4F8EF7' : '#f8f9fa',
                  border: `1px solid ${sel ? '#4F8EF7' : 'rgba(0,0,0,0.15)'}`,
                  color: sel ? '#fff' : '#6b7280'
                }}>
                <span className="font-semibold">{s.fileName}/{s.name}</span>
                <span style={{ fontSize: '0.75rem', color: sel ? 'rgba(255,255,255,0.7)' : '#9ca3af' }}>
                  {s.actualRowCount.toLocaleString()}
                </span>
              </button>
            )
          })}
        </div>

        <button onClick={onSelectAll} className="flex items-center gap-2 text-[#6b7280] hover:text-gray-900 text-sm mb-5 transition-colors">
          {allSelected && <Check size={14} className="text-[#4F8EF7]" />}
          {allSelected ? 'All selected' : 'Select all'}
        </button>

        <div className="text-[#6b7280] text-xs mb-4">
          {selected.size} sheet{selected.size!==1?'s':''} selected · {selectedRows.toLocaleString()} total rows
        </div>

        <button onClick={onStart} disabled={selected.size === 0}
          className="w-full h-12 rounded-lg font-semibold flex items-center justify-center gap-2 transition-all disabled:cursor-not-allowed"
          style={{
            background: selected.size === 0 ? '#e5e7eb' : 'linear-gradient(135deg, #4F8EF7, #7B6BF7)',
            color: selected.size === 0 ? '#9ca3af' : '#fff'
          }}>
          Start Chatting <ArrowRight size={16} />
        </button>
      </div>
    </div>
  )
}

function ChatScreen({ selectedNames, messages, sending, sendingMeta, uploading, uploadingStatus, onSend, onChangeFile, onUploadClick, sampledNotice, dataLoaded, profile, filename }) {
  const [input, setInput] = useState('')
  const messagesEndRef = useRef(null)
  const taRef = useRef(null)
  const [dynamicPlaceholder, setDynamicPlaceholder] = useState('Ask anything about your data...')
  const [loadingStatus, setLoadingStatus] = useState('')
  const [chartPromptIdx, setChartPromptIdx] = useState(0)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, sending])

  useEffect(() => {
    if (!sending) { setLoadingStatus(''); return }
    if (sendingMeta?.retrying) {
      const secs = Math.max(1, Math.ceil((sendingMeta.retryInMs || 0) / 1000))
      setLoadingStatus(`Hit a brief rate limit — retrying in ~${secs}s…`)
      return
    }
    const colHint = (sendingMeta?.mentionedColumns || []).slice(0, 2).join(', ')
    const intent = sendingMeta?.intent || 'general'
    const base = [
      'Thinking…',
      colHint ? `Looking at ${colHint}…` : 'Scanning the sheet…',
      intent === 'trend' ? 'Building a time trend…' : intent === 'compare' ? 'Comparing groups…' : intent === 'outlier' ? 'Checking for outliers…' : 'Computing a quick result…',
      'Drafting the response…'
    ]
    let i = 0
    setLoadingStatus(base[0])
    const t = setInterval(() => {
      i = (i + 1) % base.length
      setLoadingStatus(base[i])
    }, 1200)
    return () => clearInterval(t)
  }, [sending, sendingMeta])

  useEffect(() => {
    if (profile && filename) {
      setDynamicPlaceholder(generateDynamicPlaceholder(profile, filename))
    }
  }, [profile, filename])

  const submit = (e) => {
    e?.preventDefault?.()
    const text = input.trim()
    if (!text || sending || text.length > 2000 || !dataLoaded) return
    onSend(text)
    setInput('')
    if (taRef.current) taRef.current.style.height = 'auto'
  }

  const onKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault(); submit()
    }
  }

  const onChange = (e) => {
    setInput(e.target.value)
    if (taRef.current) {
      taRef.current.style.height = 'auto'
      taRef.current.style.height = Math.min(140, taRef.current.scrollHeight) + 'px'
    }
  }

  const insertChartPrompt = () => {
    if (!dataLoaded || sending) return
    const next = 'Generate me a chart for '
    setInput((prev) => {
      const p = String(prev || '')
      // Only insert once: if a chart prompt is already present, just focus the box.
      if (/\bgenerate me a (bar|pie|line )?chart for\b/i.test(p)) return p
      if (!p.trim()) return next
      if (p.endsWith(' ') || p.endsWith('\n')) return p + next
      return p + '\n' + next
    })
    // Focus + move cursor to end
    setTimeout(() => {
      const el = taRef.current
      if (!el) return
      el.focus()
      const len = el.value.length
      try { el.setSelectionRange(len, len) } catch {}
      el.style.height = 'auto'
      el.style.height = Math.min(140, el.scrollHeight) + 'px'
    }, 0)
  }

  
  return (
    <div className="flex-1 flex flex-col min-h-0" style={{ background: '#ffffff' }}>
      <div className="h-10 px-3 sm:px-5 flex items-center justify-between flex-shrink-0" style={{ borderBottom: '1px solid rgba(0,0,0,0.1)', background: 'rgba(255,255,255,0.95)' }}>
        <div className="flex items-center gap-2 overflow-x-auto">
          {selectedNames.map(n => (
            <span key={n} className="px-3 py-1 rounded-full text-[11px] font-medium whitespace-nowrap"
              style={{ background: 'rgba(79,142,247,0.1)', color: '#4F8EF7', border: '1px solid rgba(79,142,247,0.2)' }}>{n}</span>
          ))}
        </div>
        <button onClick={onChangeFile} className="text-[#6b7280] hover:text-gray-900 text-sm flex items-center gap-1.5 px-3 py-1.5 rounded-lg hover:bg-gray-100 transition-all">
          <RotateCcw size={12} /> New chat
        </button>
      </div>

      {sampledNotice && (
        <div className="px-5 py-2.5 text-xs flex items-center gap-2" style={{ background: 'rgba(234,179,8,0.1)', color: '#ca8a04', borderBottom: '1px solid rgba(234,179,8,0.2)' }}>
          <span className="font-medium">⚠️</span>
          {sampledNotice}
        </div>
      )}

      {!dataLoaded && (
        <div className="px-5 py-2.5 text-xs flex items-center justify-between" style={{ background: 'rgba(79,142,247,0.08)', color: '#6b7280', borderBottom: '1px solid rgba(79,142,247,0.15)' }}>
          <span className="flex items-center gap-2">ℹ️ Showing past conversation. File data is not stored.</span>
          <button onClick={onChangeFile} className="text-[#4F8EF7] hover:underline font-medium px-2 py-1 rounded hover:bg-gray-100 transition-all">Re-upload →</button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 sm:px-5 pb-8 pt-5">
        <div className="max-w-[800px] mx-auto">
          {uploading && (
            <div className="mb-4 text-xs text-[#6b7280] flex items-center gap-2">
              <span className="w-2 h-2 rounded-full" style={{ background: '#4F8EF7' }} />
              <span>{uploadingStatus || 'Uploading…'}</span>
            </div>
          )}
          {messages.map((m, i) => {
            const isLast = i === messages.length - 1 && !sending
            // Find the most recent user message before this one to power "Retry".
            let lastUserText = ''
            if (isLast && m.role === 'assistant' && m.errorKind) {
              for (let k = i - 1; k >= 0; k--) {
                if (messages[k]?.role === 'user' && typeof messages[k].content === 'string') {
                  lastUserText = messages[k].content
                  break
                }
              }
            }
            return (
              <MessageItem
                key={i}
                message={m}
                onSuggestion={onSend}
                isLast={isLast}
                onRetry={lastUserText ? () => onSend(lastUserText) : null}
              />
            )
          })}
          {sending && <TypingIndicator status={loadingStatus} />}
          <div ref={messagesEndRef} />
        </div>
      </div>

      <div className="px-3 sm:px-5 pb-3 pt-2 flex-shrink-0" style={{ background: 'linear-gradient(to top, #ffffff 85%, transparent)' }}>
        <form onSubmit={submit} className="max-w-[800px] mx-auto">
          <div className="flex items-end gap-2.5 px-3 py-2.5 transition-all focus-within:border-[#4F8EF7]/60 focus-within:shadow-[0_0_0_4px_rgba(79,142,247,0.1)]"
            style={{ background: '#f8f9fa', border: '1px solid rgba(0,0,0,0.15)', borderRadius: 12, boxShadow: '0 4px 18px rgba(0,0,0,0.08)' }}>
            <button type="button" onClick={onUploadClick} className="p-2 rounded-lg text-[#9ca3af] hover:text-[#4F8EF7] hover:bg-gray-200 transition-all flex-shrink-0" title="Upload files">
              <Paperclip size={18} />
            </button>
            <button
              type="button"
              onClick={insertChartPrompt}
              disabled={!dataLoaded || sending}
              className="p-2 rounded-lg text-[#9ca3af] hover:text-[#4F8EF7] hover:bg-gray-200 transition-all flex-shrink-0 disabled:cursor-not-allowed disabled:hover:bg-transparent"
              title="Insert chart request"
            >
              <BarChart3 size={18} />
            </button>
            <textarea ref={taRef} value={input} onChange={onChange} onKeyDown={onKey} rows={1}
              placeholder={dataLoaded ? dynamicPlaceholder : "Re-upload your file to chat"}
              disabled={!dataLoaded}
              className="flex-1 bg-transparent outline-none resize-none text-gray-900 placeholder:text-[#9ca3af] text-[15px] leading-6 max-h-[180px] py-2 px-1 disabled:cursor-not-allowed"
              style={{ minHeight: 44 }} />
            <button type="button" className="p-2 rounded-lg text-[#9ca3af] hover:text-[#4F8EF7] hover:bg-gray-200 transition-all flex-shrink-0">
              <Mic size={18} />
            </button>
            <button type="submit" disabled={!input.trim() || sending || !dataLoaded}
              className="w-10 h-10 rounded-lg flex items-center justify-center transition-all disabled:cursor-not-allowed flex-shrink-0"
              style={{
                background: input.trim() && !sending && dataLoaded ? 'linear-gradient(135deg, #4F8EF7, #7B6BF7)' : '#e5e7eb',
                color: input.trim() && !sending && dataLoaded ? '#fff' : '#9ca3af',
                boxShadow: input.trim() && !sending && dataLoaded ? '0 4px 16px rgba(79,142,247,0.3)' : 'none'
              }}>
              <ArrowUp size={18} />
            </button>
          </div>
          {input.length > 1500 && (
            <div className="text-center text-xs mt-2" style={{ color: input.length >= 2000 ? '#ef4444' : '#6b7280' }}>
              {input.length} / 2000 characters
            </div>
          )}
          <div className="text-center text-[0.7rem] text-[#9ca3af] mt-2 flex items-center justify-center gap-1.5">
            <span>DataChat can make mistakes.</span>
            <span className="text-[#4F8EF7] hover:underline cursor-pointer">Verify important numbers.</span>
          </div>
        </form>
      </div>
    </div>
  )
}

function MessageItem({ message, onSuggestion, isLast, onRetry }) {
  if (message.role === 'user') {
    if (message.kind === 'file') {
      return (
        <div className="flex justify-end mb-6">
          <div className="flex items-center gap-2 max-w-[80%] px-3 py-2 rounded-xl"
            style={{ background: '#f8f9fa', border: '1px solid rgba(0,0,0,0.1)' }}>
            <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0"
              style={{ background: 'rgba(79,142,247,0.12)', border: '1px solid rgba(79,142,247,0.22)' }}>
              <FileSpreadsheet size={16} className="text-[#4F8EF7]" />
            </div>
            <div className="text-gray-900 text-[14px] truncate">{message.fileName}</div>
          </div>
        </div>
      )
    }
    return (
      <div className="flex justify-end mb-8">
        <div className="text-gray-900 text-[15px] leading-relaxed max-w-[80%] px-4 py-2.5 rounded-lg"
          style={{ background: '#f8f9fa', border: '1px solid rgba(0,0,0,0.1)' }}>
          {message.content}
        </div>
      </div>
    )
  }
  const isError = !!message.errorKind
  return (
    <div className="flex gap-3.5 mb-8">
      <div className="flex-1 min-w-0 pt-0.5">
        <div className={`text-[15.5px] leading-[1.7] whitespace-pre-wrap ${isError ? 'text-[#7a3f00]' : 'text-gray-900'}`}>
          {isError ? (
            <div className="flex items-start gap-3 px-4 py-3 rounded-lg" style={{ background: '#fff7ed', border: '1px solid rgba(234,88,12,0.25)' }}>
              <span className="mt-1 w-2 h-2 rounded-full flex-shrink-0" style={{ background: '#ea580c' }} />
              <div className="flex-1">
                <div>{message.answer}</div>
                {isLast && onRetry && (
                  <button
                    onClick={onRetry}
                    className="mt-2 inline-flex items-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-md transition-all hover:bg-orange-100 active:scale-[0.99]"
                    style={{ color: '#ea580c', border: '1px solid rgba(234,88,12,0.35)' }}
                  >
                    <RotateCcw size={13} /> Try again
                  </button>
                )}
              </div>
            </div>
          ) : (
            message.answer
          )}
        </div>
        {!isError && message.chartType && message.chartType !== 'none' && <ChartRenderer message={message} />}
        {isLast && !isError && Array.isArray(message.suggestions) && message.suggestions.length > 0 && message.showSuggestions !== false && (
          <SuggestionChips suggestions={message.suggestions} onPick={onSuggestion} />
        )}
      </div>
    </div>
  )
}

function SuggestionChips({ suggestions, onPick }) {
  return (
    <div className="mt-5 flex flex-col gap-2">
      <div className="text-[11px] uppercase tracking-[0.1em] text-[#6b7280] font-medium mb-0.5">Suggested</div>
      {suggestions.slice(0, 3).map((s, i) => (
        <button key={i} onClick={() => onPick(s)}
          className="group text-left px-4 py-3 rounded-lg transition-all hover:border-blue-200 hover:bg-gray-50 active:scale-[0.99] flex items-center gap-3"
          style={{ background: '#ffffff', border: '1px solid rgba(0,0,0,0.1)' }}>
          <div className="w-7 h-7 rounded flex items-center justify-center flex-shrink-0 transition-all group-hover:bg-blue-50"
            style={{ background: 'rgba(79,142,247,0.1)' }}>
            <ArrowRight size={13} className="text-[#4F8EF7] group-hover:translate-x-0.5 transition-transform" />
          </div>
          <span className="text-gray-900 text-[14.5px] font-medium leading-snug flex-1">{s}</span>
        </button>
      ))}
    </div>
  )
}

function TypingIndicator({ status }) {
  return (
    <div className="flex items-center gap-3 mb-7">
      <div className="flex items-center gap-1">
        <span className="w-2 h-2 rounded-full dot-1" style={{ background: '#4F8EF7' }} />
        <span className="w-2 h-2 rounded-full dot-2" style={{ background: '#4F8EF7' }} />
        <span className="w-2 h-2 rounded-full dot-3" style={{ background: '#4F8EF7' }} />
      </div>
      <div className="text-[#6b7280] text-sm">{status || 'Working…'}</div>
    </div>
  )
}

function pickInitialSuggestions(profile) {
  const out = []
  const cats = (profile.columns || []).filter(c => c.type === 'categorical' && c.uniqueCount !== '500+' && Number(c.uniqueCount) <= 30)
  const nums = (profile.columns || []).filter(c => c.type === 'numeric')
  const dates = (profile.columns || []).filter(c => c.type === 'date')
  if (cats.length && nums.length) out.push(`Top 5 ${cats[0].name} by ${nums[0].name}`)
  if (dates.length && nums.length) out.push(`How does ${nums[0].name} change over time?`)
  if (nums.length) out.push(`What is the average ${nums[0].name}?`)
  out.push('Summarize this dataset')
  return out.slice(0, 4)
}
