'use client'
import { motion } from 'framer-motion'
import { useRef } from 'react'
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
  Area, AreaChart, ScatterChart, Scatter, ZAxis
} from 'recharts'
import { Download } from 'lucide-react'
import { toPng } from 'html-to-image'

const BLUE = '#4F8EF7'
const PIE_COLORS = ['#4F8EF7', '#7B6BF7', '#A763E8', '#5BC4F0', '#3D7BD9', '#9C8BFF', '#56A3FA']

function formatNum(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return ''
  const abs = Math.abs(n)
  if (abs >= 1e9) return (n/1e9).toFixed(1) + 'B'
  if (abs >= 1e6) return (n/1e6).toFixed(1) + 'M'
  if (abs >= 1e3) return (n/1e3).toFixed(1) + 'K'
  if (Number.isInteger(n)) return String(n)
  return Number(n).toFixed(2).replace(/\.?0+$/, '')
}

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null
  return (
    <div className="rounded-lg px-3 py-2 text-xs"
      style={{ background: '#1a1a26', border: '1px solid rgba(255,255,255,0.1)', boxShadow: '0 4px 12px rgba(0,0,0,0.4)' }}>
      <div className="text-[#8b8b9e] mb-1">{label}</div>
      {payload.map((p, i) => (
        <div key={i} style={{ color: p.color || BLUE }}>
          <span className="font-mono font-semibold">{formatNum(p.value)}</span>
        </div>
      ))}
    </div>
  )
}

function StatCard({ value, label, subtitle, title }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
      className="rounded-2xl p-5 my-3"
      style={{ background: 'linear-gradient(135deg, #16161f 0%, #1a1a2e 100%)', border: '1px solid rgba(79,142,247,0.2)', borderLeft: '3px solid #4F8EF7' }}>
      {label && <div className="text-[#8b8b9e] text-[11px] uppercase tracking-[0.1em] font-medium">{label}</div>}
      <div className="text-3xl font-semibold text-white mt-1.5 font-mono tracking-tight">{value}</div>
      {subtitle && <div className="text-[#8b8b9e] text-sm mt-1.5">{subtitle}</div>}
      {title && !label && <div className="text-[#8b8b9e] text-xs mt-2">{title}</div>}
    </motion.div>
  )
}

function ChartShell({ title, children, footer, onDownload }) {
  const chartRef = useRef(null)
  
  const handleDownload = async () => {
    if (!chartRef.current) return
    
    try {
      const dataUrl = await toPng(chartRef.current, {
        width: 1200,
        height: 600,
        quality: 1,
        backgroundColor: '#13131c'
      })
      
      const link = document.createElement('a')
      link.download = `${title?.replace(/\s+/g, '-').toLowerCase() || 'chart'}-${Date.now()}.png`
      link.href = dataUrl
      link.click()
    } catch (error) {
      console.error('Failed to download chart:', error)
    }
  }
  
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
      className="rounded-2xl p-4 my-3 w-full"
      style={{ background: '#13131c', border: '1px solid rgba(255,255,255,0.08)' }}>
      {title && (
        <div className="flex items-center justify-between mb-3">
          <div className="text-white text-sm font-semibold">{title}</div>
          <button 
            onClick={handleDownload}
            className="text-[#4a4a5e] hover:text-[#4F8EF7] transition-colors flex items-center gap-1 px-2 py-1 rounded hover:bg-gray-800"
            title="Download as PNG">
            <Download size={14} />
          </button>
        </div>
      )}
      <div ref={chartRef} style={{ width: '100%', height: 280 }}>{children}</div>
      {footer && <div className="mt-3 text-xs text-[#8b8b9e]">{footer}</div>}
    </motion.div>
  )
}

export default function ChartRenderer({ message }) {
  const { chartType, chartTitle, chartData, statValue, statLabel, statSubtitle } = message

  if (chartType === 'stat') {
    return <StatCard value={statValue} label={statLabel} subtitle={statSubtitle} title={chartTitle} />
  }

  if (!Array.isArray(chartData) || chartData.length === 0) return null

  // BAR
  if (chartType === 'bar') {
    return (
      <ChartShell title={chartTitle}>
        <ResponsiveContainer>
          <BarChart data={chartData} margin={{ top: 10, right: 16, bottom: 32, left: 0 }}>
            <defs>
              <linearGradient id="barFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={BLUE} stopOpacity={0.95} />
                <stop offset="100%" stopColor={BLUE} stopOpacity={0.55} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#1e1e2e" vertical={false} />
            <XAxis dataKey="label" stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} angle={-20} textAnchor="end" height={50} interval={0} />
            <YAxis stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} tickFormatter={formatNum} width={50} />
            <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(79,142,247,0.06)' }} />
            <Bar dataKey="value" fill="url(#barFill)" radius={[6,6,0,0]} maxBarSize={64} />
          </BarChart>
        </ResponsiveContainer>
      </ChartShell>
    )
  }

  // LINE
  if (chartType === 'line') {
    return (
      <ChartShell title={chartTitle}>
        <ResponsiveContainer>
          <LineChart data={chartData} margin={{ top: 10, right: 16, bottom: 24, left: 0 }}>
            <CartesianGrid stroke="#1e1e2e" vertical={false} />
            <XAxis dataKey="label" stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} />
            <YAxis stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} tickFormatter={formatNum} width={50} />
            <Tooltip content={<CustomTooltip />} />
            <Line type="monotone" dataKey="value" stroke={BLUE} strokeWidth={2.5} dot={{ fill: BLUE, r: 3 }} activeDot={{ r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </ChartShell>
    )
  }

  // AREA
  if (chartType === 'area') {
    return (
      <ChartShell title={chartTitle}>
        <ResponsiveContainer>
          <AreaChart data={chartData} margin={{ top: 10, right: 16, bottom: 24, left: 0 }}>
            <defs>
              <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={BLUE} stopOpacity={0.55} />
                <stop offset="100%" stopColor={BLUE} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#1e1e2e" vertical={false} />
            <XAxis dataKey="label" stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} />
            <YAxis stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} tickFormatter={formatNum} width={50} />
            <Tooltip content={<CustomTooltip />} />
            <Area type="monotone" dataKey="value" stroke={BLUE} strokeWidth={2.5} fill="url(#areaFill)" />
          </AreaChart>
        </ResponsiveContainer>
      </ChartShell>
    )
  }

  // PIE
  if (chartType === 'pie') {
    const total = chartData.reduce((s, d) => s + (Number(d.value) || 0), 0)
    return (
      <ChartShell title={chartTitle}>
        <ResponsiveContainer>
          <PieChart>
            <Pie data={chartData} dataKey="value" nameKey="label" cx="50%" cy="50%" outerRadius={100} innerRadius={56} paddingAngle={2}
              label={({ label, value }) => `${label} (${total ? Math.round((value/total)*100) : 0}%)`}
              labelLine={{ stroke: '#3a3a4e' }}>
              {chartData.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} stroke="none" />)}
            </Pie>
            <Tooltip content={<CustomTooltip />} />
          </PieChart>
        </ResponsiveContainer>
      </ChartShell>
    )
  }

  // SCATTER — chartData has { label, value, x } or { x, y }
  if (chartType === 'scatter') {
    const data = chartData.map(d => ({
      x: typeof d.x === 'number' ? d.x : (typeof d.label === 'number' ? d.label : parseFloat(d.label) || 0),
      y: Number(d.value) || Number(d.y) || 0,
      label: d.label
    }))
    return (
      <ChartShell title={chartTitle}>
        <ResponsiveContainer>
          <ScatterChart margin={{ top: 10, right: 16, bottom: 24, left: 0 }}>
            <CartesianGrid stroke="#1e1e2e" />
            <XAxis dataKey="x" type="number" stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} tickFormatter={formatNum} />
            <YAxis dataKey="y" type="number" stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} tickFormatter={formatNum} width={50} />
            <ZAxis range={[40, 80]} />
            <Tooltip content={<CustomTooltip />} cursor={{ strokeDasharray: '3 3', stroke: 'rgba(79,142,247,0.4)' }} />
            <Scatter data={data} fill={BLUE} fillOpacity={0.7} />
          </ScatterChart>
        </ResponsiveContainer>
      </ChartShell>
    )
  }

  // HISTOGRAM — render as bar chart with no gaps
  if (chartType === 'histogram') {
    return (
      <ChartShell title={chartTitle}>
        <ResponsiveContainer>
          <BarChart data={chartData} margin={{ top: 10, right: 16, bottom: 32, left: 0 }} barCategoryGap={1}>
            <defs>
              <linearGradient id="histFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={BLUE} stopOpacity={0.95} />
                <stop offset="100%" stopColor={BLUE} stopOpacity={0.5} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#1e1e2e" vertical={false} />
            <XAxis dataKey="label" stroke="#8b8b9e" tick={{ fontSize: 10, fill: '#8b8b9e' }} angle={-30} textAnchor="end" height={56} interval={0} />
            <YAxis stroke="#8b8b9e" tick={{ fontSize: 11, fill: '#8b8b9e' }} tickFormatter={formatNum} width={50} />
            <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(79,142,247,0.06)' }} />
            <Bar dataKey="value" fill="url(#histFill)" radius={[2,2,0,0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartShell>
    )
  }

  return null
}
