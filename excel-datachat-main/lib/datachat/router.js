// Question router + context builder + micro-aggregation
// Pure functions, runs synchronously on main thread

function normalize(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ''); }

const SYNONYMS = {
  revenue: ['sales','income','earnings','proceeds','turnover','amount'],
  quantity: ['units','count','volume','qty'],
  date: ['time','when','period','month','year','day'],
  customer: ['client','buyer','user','account'],
  product: ['item','sku','goods','merchandise'],
  category: ['segment','group','type','class','department'],
  profit: ['margin','gain','return','net'],
  discount: ['reduction','deal','offer','promo'],
  price: ['cost','rate','value']
};

function detectMentionedColumns(question, columns) {
  const q = normalize(question);
  const matches = [];
  for (const col of columns) {
    const c = normalize(col.name);
    if (c.length >= 2 && q.includes(c)) { matches.push(col.name); continue; }
    // Synonym check
    const syns = SYNONYMS[c] || [];
    if (syns.some(syn => q.includes(normalize(syn)))) { matches.push(col.name); continue; }
    // Reverse synonym
    for (const [base, list] of Object.entries(SYNONYMS)) {
      if (list.some(syn => normalize(syn) === c) && q.includes(base)) { matches.push(col.name); break; }
    }
  }
  return [...new Set(matches)];
}

function detectIntent(question) {
  const q = question.toLowerCase();
  if (/\b(summar|overview|describe|explain this|what(?:'s| is) in|what do i have)/i.test(q)) return 'summary';
  if (/\b(outlier|anomal|unusual|spike|unexpected|weird)/i.test(q)) return 'outlier';
  if (/\b(correlat|relationship|affect|impact|influence)\b/i.test(q)) return 'correlation';
  if (/\btop\s+\d|\bbottom\s+\d|\bbest\b|\bworst\b|\bhighest\b|\blowest\b|\branked?\b/i.test(q)) return 'rank';
  if (/\bover time|by month|by year|by week|by day|trend|growth|month over month|yoy/i.test(q)) return 'trend';
  if (/\b(compare|vs\.|versus|difference between|which is)/i.test(q)) return 'compare';
  if (/\b(where|filter|only|find rows|show rows|show me rows)\b/i.test(q)) return 'filter';
  if (/\b(total|sum|count|how many|how much|average|mean|median)\b/i.test(q)) return 'aggregate';
  if (/\b(distribution|histogram|spread|range)\b/i.test(q)) return 'distribution';
  if (/^(hi|hello|hey|thanks|thank you|what is|what does|how do|how does|why|explain)/i.test(q)) {
    return 'conversational';
  }
  return 'general';
}

export function routeQuestion(question, profile) {
  const intent = detectIntent(question);
  const mentioned = detectMentionedColumns(question, profile.columns || []);
  // Conversational with no column mention => no data
  if (intent === 'conversational' && mentioned.length === 0) {
    return { tier: 'CONVERSATIONAL', intent, mentionedColumns: [] };
  }
  // Outlier / filter / specific row queries => need sample
  if (intent === 'outlier' || intent === 'filter') {
    return { tier: 'SAMPLE_NEEDED', intent, mentionedColumns: mentioned };
  }
  // Top N / specific aggregation that's not in groupSummaries => AGGREGATED
  if (intent === 'rank' && mentioned.length >= 1) {
    return { tier: 'AGGREGATED', intent, mentionedColumns: mentioned };
  }
  if (intent === 'aggregate' && mentioned.length >= 1) {
    // Check if simple total of one numeric column => can use profile
    return { tier: 'AGGREGATED', intent, mentionedColumns: mentioned };
  }
  // Default: profile only
  return { tier: 'PROFILE_ONLY', intent, mentionedColumns: mentioned };
}

// Estimate tokens
function estTokens(obj) {
  return Math.ceil(JSON.stringify(obj).length / 3.5);
}

function stripColumn(col, level = 0) {
  const c = { ...col };
  if (level >= 1) delete c.histogram;
  if (level >= 1 && c.temporalDistribution) c.temporalDistribution = c.temporalDistribution.slice(-12);
  if (level >= 2 && c.topValues) c.topValues = c.topValues.slice(0, 5);
  if (level >= 2) delete c.sampleValues;
  if (level >= 3 && c.temporalDistribution) c.temporalDistribution = c.temporalDistribution.slice(-6);
  if (level >= 3) delete c.topValues;
  return c;
}

export function buildContext(profiles, route, question) {
  const TOKEN_BUDGET = 12000;
  const ctx = { sheets: [] };
  for (const profile of profiles) {
    const sheet = {
      name: profile.name,
      rowCount: profile.rowCount,
      columnCount: profile.columnCount,
      sampled: profile.sampled || false
    };
    if (profile.sampled) {
      sheet.sampleSize = profile.sampleSize;
      sheet.estimatedTotalRows = profile.actualRowCount;
    }
    // Step 2: relevant columns or all
    const dateCols = (profile.columns || []).filter(c => c.type === 'date');
    let cols;
    if (route.mentionedColumns.length === 0 || route.intent === 'summary') {
      cols = profile.columns || [];
    } else {
      cols = (profile.columns || []).filter(c =>
        route.mentionedColumns.includes(c.name) || dateCols.includes(c)
      );
      if (cols.length === 0) cols = profile.columns || [];
    }
    sheet.columns = cols.map(c => stripColumn(c, 0));
    // Step 4-5
    if (route.intent === 'trend' || route.intent === 'compare' || route.intent === 'rank' || route.intent === 'summary') {
      const gs = (profile.groupSummaries || []).filter(g =>
        route.mentionedColumns.length === 0 ||
        route.mentionedColumns.includes(g.groupBy) ||
        route.mentionedColumns.includes(g.metric)
      );
      sheet.groupSummaries = gs.length ? gs : (profile.groupSummaries || []).slice(0, 2);
    }
    if (route.intent === 'correlation' || route.intent === 'summary') {
      sheet.correlations = profile.correlations || [];
    }
    ctx.sheets.push(sheet);
  }
  // Token-budget pruning
  let level = 0;
  while (estTokens(ctx) > TOKEN_BUDGET && level < 4) {
    level++;
    for (const sh of ctx.sheets) {
      sh.columns = sh.columns.map(c => stripColumn(c, level));
    }
    if (level >= 2) {
      for (const sh of ctx.sheets) {
        if (sh.groupSummaries) sh.groupSummaries = sh.groupSummaries.slice(0, 2);
      }
    }
    if (level >= 3) {
      for (const sh of ctx.sheets) {
        delete sh.groupSummaries;
      }
    }
  }
  return ctx;
}

// === MICRO-AGGREGATION (browser side) ===

function toNum(v) {
  if (typeof v === 'number') return v;
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[$,\s%]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function findClosestColumn(token, columns, types) {
  if (!token) return null;
  const t = normalize(token);
  // Direct
  for (const c of columns) {
    if (types && !types.includes(c.type)) continue;
    if (normalize(c.name) === t) return c.name;
  }
  // Partial
  for (const c of columns) {
    if (types && !types.includes(c.type)) continue;
    if (normalize(c.name).includes(t) || t.includes(normalize(c.name))) return c.name;
  }
  // Synonym
  for (const c of columns) {
    if (types && !types.includes(c.type)) continue;
    const cn = normalize(c.name);
    const syns = SYNONYMS[cn] || [];
    if (syns.some(s => normalize(s) === t || t.includes(normalize(s)))) return c.name;
  }
  return null;
}

export function runAggregation(question, route, profile, rows) {
  // Try patterns and return small result
  const q = question.toLowerCase();
  const cols = profile.columns || [];
  const numCols = cols.filter(c => c.type === 'numeric');
  const catCols = cols.filter(c => c.type === 'categorical' || c.type === 'boolean');

  // Pattern: top N [metric] by [category]
  let m = q.match(/top\s+(\d+)\s+(.+?)\s+by\s+(.+?)(?:\?|$)/i);
  if (m) {
    const n = parseInt(m[1]);
    const metricCol = findClosestColumn(m[2], cols, ['numeric']) || (numCols[0] && numCols[0].name);
    const groupCol = findClosestColumn(m[3], cols);
    if (metricCol && groupCol) {
      return doGroupBy(rows, groupCol, metricCol, 'sum', n);
    }
  }
  // Pattern: top N [group] (default metric = first numeric)
  m = q.match(/top\s+(\d+)\s+(.+?)(?:\?|$)/i);
  if (m && route.mentionedColumns.length >= 1) {
    const n = parseInt(m[1]);
    const groupCol = findClosestColumn(m[2], cols, ['categorical','boolean']) || route.mentionedColumns[0];
    const metricCol = numCols[0] && numCols[0].name;
    if (metricCol && groupCol) return doGroupBy(rows, groupCol, metricCol, 'sum', n);
  }
  // Total / sum / average of [metric]
  m = q.match(/(total|sum|average|mean|count|how many)\s+(?:of\s+)?(.+?)(?:\?|$)/i);
  if (m) {
    const op = m[1].toLowerCase();
    const agg = (op === 'count' || op === 'how many') ? 'count' : (op.startsWith('avg') || op.startsWith('mean') || op === 'average') ? 'mean' : 'sum';
    const metricCol = findClosestColumn(m[2], cols, ['numeric']) || (numCols[0] && numCols[0].name);
    const groupCol = route.mentionedColumns.find(c => {
      const col = cols.find(x => x.name === c);
      return col && (col.type === 'categorical' || col.type === 'boolean');
    });
    if (metricCol && groupCol) return doGroupBy(rows, groupCol, metricCol, agg, 25);
    if (metricCol) {
      const total = rows.reduce((s,r) => { const v = toNum(r[metricCol]); return v !== null ? s+v : s; }, 0);
      const n = rows.reduce((s,r) => toNum(r[metricCol]) !== null ? s+1 : s, 0);
      return { kind: 'scalar', metric: metricCol, agg, value: agg === 'mean' ? total/Math.max(1,n) : (agg === 'count' ? n : total) };
    }
  }
  return null;
}

function doGroupBy(rows, groupCol, metricCol, agg, limit) {
  const map = new Map();
  for (const r of rows) {
    const g = r[groupCol];
    if (g === null || g === undefined || g === '') continue;
    const key = String(g);
    const e = map.get(key) || { sum: 0, count: 0 };
    if (agg === 'count') { e.count++; }
    else {
      const v = toNum(r[metricCol]);
      if (v === null) continue;
      e.sum += v; e.count++;
    }
    map.set(key, e);
  }
  const data = [...map.entries()].map(([group, e]) => {
    const value = agg === 'mean' ? e.sum/Math.max(1,e.count) : (agg === 'count' ? e.count : e.sum);
    return { group, value: +value.toFixed(2), count: e.count };
  }).sort((a,b) => b.value - a.value).slice(0, limit);
  return { kind: 'groupBy', groupBy: groupCol, metric: metricCol, agg, data };
}

export function runFilterSample(question, route, rows) {
  // For outlier / filter intents — return up to 50 representative rows
  // For now: simple heuristic — sort by mentioned numeric column desc/asc, take 25 highest + 25 lowest
  const lower = question.toLowerCase();
  const cols = route.mentionedColumns;
  if (cols.length === 0) return null;
  // Find first numeric column
  let numCol = null;
  for (const c of cols) {
    const sample = rows.slice(0, 50).map(r => r[c]);
    const numeric = sample.filter(v => v !== null && v !== '' && !isNaN(Number(String(v).replace(/[$,\s%]/g,''))));
    if (numeric.length > sample.length * 0.5) { numCol = c; break; }
  }
  if (!numCol) {
    return { kind: 'sample', rows: rows.slice(0, 30) };
  }
  const valued = rows.map(r => ({ row: r, v: toNum(r[numCol]) })).filter(x => x.v !== null);
  valued.sort((a,b) => b.v - a.v);
  const top25 = valued.slice(0, 25).map(x => x.row);
  const bottom25 = valued.slice(-25).map(x => x.row);
  return { kind: 'sample', rows: [...top25, ...bottom25] };
}
