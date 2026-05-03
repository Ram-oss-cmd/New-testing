// Statistical profile builder — runs in browser main thread
// Builds compact SheetProfile from raw rows. Never sends rows to API.

function isNumeric(v) {
  if (v === null || v === undefined || v === '') return false;
  if (typeof v === 'number') return Number.isFinite(v);
  const n = Number(String(v).replace(/[$,\s%]/g, ''));
  return Number.isFinite(n);
}
function toNumber(v) {
  if (typeof v === 'number') return v;
  return Number(String(v).replace(/[$,\s%]/g, ''));
}

function isDateLike(v) {
  if (v instanceof Date) return !isNaN(v);
  if (typeof v !== 'string') return false;
  if (v.length < 6) return false;
  // ISO or common formats
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(v)) return true;
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(v)) return true;
  const d = new Date(v);
  return !isNaN(d) && d.getFullYear() > 1900 && d.getFullYear() < 2100;
}
function toDate(v) {
  if (v instanceof Date) return v;
  return new Date(v);
}

function isBooleanLike(v) {
  if (typeof v === 'boolean') return true;
  if (v === null || v === undefined) return false;
  const s = String(v).trim().toLowerCase();
  return ['true','false','yes','no','y','n','1','0'].includes(s);
}
function toBool(v) {
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  return ['true','yes','y','1'].includes(s);
}

// Detect column type by sampling first 200 non-null values
function detectColumnType(rows, colName) {
  let numCount = 0, dateCount = 0, boolCount = 0, total = 0;
  for (let i = 0; i < rows.length && total < 200; i++) {
    const v = rows[i][colName];
    if (v === null || v === undefined || v === '') continue;
    total++;
    if (typeof v === 'number') { numCount++; continue; }
    if (isBooleanLike(v) && (typeof v === 'boolean' || ['true','false','yes','no'].includes(String(v).trim().toLowerCase()))) {
      boolCount++; continue;
    }
    if (isNumeric(v)) numCount++;
    else if (isDateLike(v)) dateCount++;
  }
  if (total === 0) return 'categorical';
  if (boolCount / total > 0.8) return 'boolean';
  if (numCount / total > 0.8) return 'numeric';
  if (dateCount / total > 0.7) return 'date';
  return 'categorical';
}

function profileNumeric(rows, col) {
  let count = 0, nullCount = 0, sum = 0, sumSq = 0, sumCubes = 0;
  let min = Infinity, max = -Infinity, zeroCount = 0, negativeCount = 0;
  const reservoir = [];
  const RES_SIZE = 1000;
  let seen = 0;
  for (const row of rows) {
    const raw = row[col];
    if (raw === null || raw === undefined || raw === '') { nullCount++; continue; }
    if (!isNumeric(raw)) { nullCount++; continue; }
    const v = toNumber(raw);
    count++; sum += v; sumSq += v*v; sumCubes += v*v*v;
    if (v < min) min = v;
    if (v > max) max = v;
    if (v === 0) zeroCount++;
    if (v < 0) negativeCount++;
    // Reservoir sampling
    if (reservoir.length < RES_SIZE) reservoir.push(v);
    else {
      const j = Math.floor(Math.random() * (seen+1));
      if (j < RES_SIZE) reservoir[j] = v;
    }
    seen++;
  }
  if (count === 0) return { name: col, type: 'numeric', count: 0, nullCount, empty: true };
  const mean = sum / count;
  const variance = (sumSq / count) - (mean * mean);
  const stddev = Math.sqrt(Math.max(0, variance));
  // Percentiles from reservoir
  const sorted = [...reservoir].sort((a,b) => a-b);
  const pct = (p) => sorted.length ? sorted[Math.min(sorted.length-1, Math.floor(sorted.length * p))] : 0;
  const median = pct(0.5), p25 = pct(0.25), p75 = pct(0.75);
  // Skewness
  const skewness = stddev > 0 ? ((sumCubes/count) - 3*mean*variance - mean*mean*mean) / Math.pow(stddev,3) : 0;
  // 8-bucket histogram
  const range = max - min;
  const buckets = 8;
  const histogram = [];
  if (range > 0) {
    const step = range / buckets;
    const counts = new Array(buckets).fill(0);
    for (const v of reservoir) {
      let idx = Math.floor((v - min) / step);
      if (idx >= buckets) idx = buckets - 1;
      if (idx < 0) idx = 0;
      counts[idx]++;
    }
    // Scale up to estimated full distribution
    const scale = count / reservoir.length;
    for (let i = 0; i < buckets; i++) {
      histogram.push({
        from: +(min + i*step).toFixed(2),
        to: +(min + (i+1)*step).toFixed(2),
        count: Math.round(counts[i] * scale),
        pct: +((counts[i]/reservoir.length)*100).toFixed(1)
      });
    }
  }
  return {
    name: col, type: 'numeric',
    count, nullCount,
    min: +min.toFixed(2), max: +max.toFixed(2),
    mean: +mean.toFixed(2), median: +median.toFixed(2),
    p25: +p25.toFixed(2), p75: +p75.toFixed(2),
    stddev: +stddev.toFixed(2), skewness: +skewness.toFixed(2),
    zeroCount, negativeCount,
    histogram,
    sampleValues: [min, p25, median, p75, max].map(x => +Number(x).toFixed(2))
  };
}

function profileCategorical(rows, col) {
  const counts = new Map();
  let total = 0, nullCount = 0, overflow = false;
  const MAX_UNIQUE = 500;
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined || v === '') { nullCount++; continue; }
    const s = String(v);
    total++;
    if (counts.has(s)) counts.set(s, counts.get(s)+1);
    else if (counts.size < MAX_UNIQUE) counts.set(s, 1);
    else overflow = true;
  }
  const sorted = [...counts.entries()].sort((a,b) => b[1] - a[1]);
  const top = sorted.slice(0, 15).map(([value, count]) => ({
    value, count, pct: +((count/total)*100).toFixed(1)
  }));
  const otherCount = sorted.slice(15).reduce((s,[,c]) => s+c, 0);
  return {
    name: col, type: 'categorical',
    count: total, nullCount,
    uniqueCount: overflow ? '500+' : counts.size,
    overflow,
    topValues: top,
    otherCount,
    otherPct: total > 0 ? +((otherCount/total)*100).toFixed(1) : 0
  };
}

function profileDate(rows, col) {
  let count = 0, nullCount = 0;
  let minD = null, maxD = null;
  const monthly = new Map();
  for (const row of rows) {
    const v = row[col];
    if (!v) { nullCount++; continue; }
    const d = toDate(v);
    if (isNaN(d)) { nullCount++; continue; }
    count++;
    if (!minD || d < minD) minD = d;
    if (!maxD || d > maxD) maxD = d;
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    monthly.set(key, (monthly.get(key) || 0) + 1);
  }
  if (count === 0) return { name: col, type: 'date', count: 0, nullCount, empty: true };
  const spanDays = Math.round((maxD - minD)/(1000*60*60*24));
  let spanLabel;
  if (spanDays > 365*2) spanLabel = `${(spanDays/365).toFixed(1)} years`;
  else if (spanDays > 60) spanLabel = `${Math.round(spanDays/30)} months`;
  else spanLabel = `${spanDays} days`;
  const dist = [...monthly.entries()].sort((a,b) => a[0].localeCompare(b[0]))
    .map(([period, count]) => ({ period, count }));
  return {
    name: col, type: 'date',
    count, nullCount,
    min: minD.toISOString().slice(0,10),
    max: maxD.toISOString().slice(0,10),
    spanDays, spanLabel,
    granularity: spanDays > 365*2 ? 'month' : 'day',
    uniqueCount: monthly.size,
    temporalDistribution: dist
  };
}

function profileBoolean(rows, col) {
  let trueCount = 0, falseCount = 0, nullCount = 0;
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined || v === '') { nullCount++; continue; }
    if (toBool(v)) trueCount++; else falseCount++;
  }
  const total = trueCount + falseCount;
  return {
    name: col, type: 'boolean',
    count: total, nullCount, trueCount, falseCount,
    truePct: total ? +((trueCount/total)*100).toFixed(1) : 0,
    falsePct: total ? +((falseCount/total)*100).toFixed(1) : 0
  };
}

function computeCorrelations(rows, numericCols) {
  // Use reservoir sample of up to 1000 rows
  const sample = rows.length > 1000 ? rows.filter((_, i) => i % Math.ceil(rows.length/1000) === 0).slice(0, 1000) : rows;
  const out = [];
  for (let i = 0; i < numericCols.length; i++) {
    for (let j = i+1; j < numericCols.length; j++) {
      const a = numericCols[i], b = numericCols[j];
      const xs = [], ys = [];
      for (const r of sample) {
        const x = r[a], y = r[b];
        if (isNumeric(x) && isNumeric(y)) {
          xs.push(toNumber(x)); ys.push(toNumber(y));
        }
      }
      if (xs.length < 10) continue;
      const n = xs.length;
      const mx = xs.reduce((s,v) => s+v, 0)/n;
      const my = ys.reduce((s,v) => s+v, 0)/n;
      let num = 0, dx = 0, dy = 0;
      for (let k = 0; k < n; k++) {
        const a1 = xs[k]-mx, b1 = ys[k]-my;
        num += a1*b1; dx += a1*a1; dy += b1*b1;
      }
      const denom = Math.sqrt(dx*dy);
      if (denom === 0) continue;
      const r = num/denom;
      if (Math.abs(r) >= 0.3) {
        let strength = 'weak';
        const ar = Math.abs(r);
        if (ar >= 0.7) strength = 'strong';
        else if (ar >= 0.5) strength = 'moderate';
        const dir = r > 0 ? 'positive' : 'negative';
        out.push({ col1: a, col2: b, r: +r.toFixed(2), strength: `${strength} ${dir}` });
      }
    }
  }
  return out.sort((a,b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, 5);
}

function computeGroupSummaries(rows, columns) {
  // top 3 categorical x top 3 numeric
  const cats = columns.filter(c => c.type === 'categorical' && c.uniqueCount !== '500+' && Number(c.uniqueCount) <= 50).slice(0, 3);
  const nums = columns.filter(c => c.type === 'numeric').slice(0, 3);
  const out = [];
  for (const cat of cats) {
    for (const num of nums) {
      const map = new Map();
      for (const row of rows) {
        const g = row[cat.name];
        const v = row[num.name];
        if (g === null || g === undefined || g === '') continue;
        if (!isNumeric(v)) continue;
        const key = String(g);
        const ent = map.get(key) || { sum: 0, count: 0 };
        ent.sum += toNumber(v); ent.count++;
        map.set(key, ent);
      }
      const data = [...map.entries()]
        .map(([group, e]) => ({ group, value: +e.sum.toFixed(2), count: e.count }))
        .sort((a,b) => b.value - a.value)
        .slice(0, 15);
      if (data.length > 0) {
        out.push({ groupBy: cat.name, metric: num.name, aggregation: 'sum', data });
      }
    }
  }
  return out;
}

export function buildSheetProfile(name, rows) {
  if (!rows || rows.length === 0) {
    return { name, rowCount: 0, columnCount: 0, columns: [], correlations: [], groupSummaries: [] };
  }
  const colNames = Object.keys(rows[0]);
  const columns = [];
  for (const col of colNames) {
    const t = detectColumnType(rows, col);
    if (t === 'numeric') columns.push(profileNumeric(rows, col));
    else if (t === 'date') columns.push(profileDate(rows, col));
    else if (t === 'boolean') columns.push(profileBoolean(rows, col));
    else columns.push(profileCategorical(rows, col));
  }
  const numericCols = columns.filter(c => c.type === 'numeric' && !c.empty).map(c => c.name);
  const correlations = numericCols.length >= 2 ? computeCorrelations(rows, numericCols) : [];
  const groupSummaries = computeGroupSummaries(rows, columns);
  return {
    name,
    rowCount: rows.length,
    columnCount: colNames.length,
    sampled: false,
    computedAt: Date.now(),
    columns,
    correlations,
    groupSummaries
  };
}

// Stratified sample for SAMPLE mode (large files)
export function stratifiedSample(rows, target = 3000) {
  const n = rows.length;
  if (n <= target) return rows;
  const first = rows.slice(0, Math.min(2000, Math.floor(target*0.66)));
  const last = rows.slice(-Math.min(500, Math.floor(target*0.16)));
  const middleCount = target - first.length - last.length;
  const step = Math.floor(n / middleCount);
  const middle = [];
  for (let i = first.length; i < n - last.length && middle.length < middleCount; i += step) {
    middle.push(rows[i]);
  }
  return [...first, ...middle, ...last];
}
