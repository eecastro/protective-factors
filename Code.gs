/**
 * Protective Factors self-check: class data collector
 * Developed by Eric E Castro, Psychology Department, St Ignatius College Prep
 *
 * Receives anonymous scores from the GitHub Pages self-check and saves one row
 * per student to the "Responses" tab, with the date only (no time of day).
 * If a student changes an answer, the page resends with the same random
 * submission ID and the script updates that row instead of adding another.
 * It also returns class averages to the page.
 * The "Trends" tab averages every measure by school year, with a chart.
 *
 * Setup: paste into Extensions > Apps Script in a new Google Sheet, run setup()
 * once, then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 * After editing this script later, redeploy: Deploy > Manage deployments > Edit > New version.
 *
 * Instructor dashboard (dashboard.html): run setDashboardKey() once to create a private key.
 * The dashboard asks for that key and receives class averages by semester, school year,
 * and section. It never receives individual rows, and groups under MIN_N stay hidden.
 *
 * Since page version 2026.2 each row also holds the 15 statement ratings (columns P to AD),
 * so the dashboard can show statement averages, reliability, score distributions and
 * correlations. Rows saved by older versions have those columns blank and are left out
 * of the statement-level results only. After updating this script, run setup() once more
 * to add the new column headings (it keeps every existing row).
 */

var RESPONSES = 'Responses';
var TRENDS = 'Trends';
var MIN_N = 5;                  // never return averages for fewer than this many students
var YEAR_STARTS_MONTH = 8;      // school year starts in August (1 = January)

var FACTOR_IDS = ['social', 'coping', 'health', 'purpose', 'esteem', 'thinking'];
var HEADERS = [
  'Date', 'School year', 'Section',
  'Social support', 'Coping skills', 'Physical health', 'Sense of purpose', 'Self-esteem', 'Healthy thinking',
  'Close to people at school (1 = yes)', 'Active days (past 7)', 'Sleep hours (school night)', 'Lonely yesterday (1 = yes)',
  'Page version', 'Submission ID (random)'
];
var ID_COL = HEADERS.length;   // column O (kept here so older rows still match)

// The 15 statements, in page order. Columns P to AD. Keep in step with FACTORS in index.html.
var ITEM_FACTORS = ['social', 'social', 'social', 'coping', 'coping', 'health', 'health', 'health',
                    'purpose', 'purpose', 'esteem', 'esteem', 'esteem', 'thinking', 'thinking'];
var ITEM_HEADERS = ITEM_FACTORS.map(function (f, i) { return 'Statement ' + (i + 1) + ' (' + f + ')'; });
var ITEM_COL = ID_COL + 1;      // column P
var ALL_HEADERS = HEADERS.concat(ITEM_HEADERS);
var CORR_MIN_N = 10;            // dashboard: correlations need at least this many students
var KEY_PROP = 'DASHBOARD_KEY';
var LOW_CUTOFF = 2.5;           // dashboard: share of students whose factor average is below this
var HIGH_CUTOFF = 4;            // dashboard: share of students whose factor average is at or above this

/* ---------- One-time setup: run this once from the editor ---------- */
function setup() {
  var ss = SpreadsheetApp.getActive();

  var sh = ss.getSheetByName(RESPONSES) || ss.insertSheet(RESPONSES, 0);
  ensureColumns(sh);
  sh.getRange(1, 1, 1, ALL_HEADERS.length).setValues([ALL_HEADERS]);   // also upgrades older headers
  sh.setFrozenRows(1);
  sh.getRange('1:1').setFontWeight('bold').setWrap(true);
  sh.getRange('A:A').setNumberFormat('yyyy-mm-dd');
  sh.getRange('B:C').setNumberFormat('@');           // keep "2026-27" as text
  sh.getRange('D:I').setNumberFormat('0.00');
  sh.getRange(1, ITEM_COL, sh.getMaxRows(), ITEM_FACTORS.length).setNumberFormat('0');

  var tr = ss.getSheetByName(TRENDS) || ss.insertSheet(TRENDS);
  tr.clear();
  tr.getRange('A1').setFormula(
    '=QUERY(' + RESPONSES + '!A:N,' +
    '"select B, count(D), avg(D), avg(E), avg(F), avg(G), avg(H), avg(I), avg(J), avg(K), avg(L), avg(M) ' +
    'where B is not null group by B order by B ' +
    'label B \'School year\', count(D) \'Students\', avg(D) \'Social support\', avg(E) \'Coping skills\', ' +
    'avg(F) \'Physical health\', avg(G) \'Sense of purpose\', avg(H) \'Self-esteem\', avg(I) \'Healthy thinking\', ' +
    'avg(J) \'Close to people at school\', avg(K) \'Avg active days\', avg(L) \'Avg sleep hours\', avg(M) \'Lonely yesterday\'", 1)'
  );
  tr.getRange('C:H').setNumberFormat('0.00');
  tr.getRange('I:I').setNumberFormat('0%');
  tr.getRange('J:K').setNumberFormat('0.0');
  tr.getRange('L:L').setNumberFormat('0%');
  tr.getRange('1:1').setFontWeight('bold').setWrap(true);
  tr.setFrozenRows(1);
  tr.getRange('A30').setValue('Rows with fewer than ' + MIN_N + ' students are too small to read much into.')
    .setFontStyle('italic');

  tr.getCharts().forEach(function (c) { tr.removeChart(c); });
  var chart = tr.newChart()
    .setChartType(Charts.ChartType.LINE)
    .addRange(tr.getRange('A1:A25'))
    .addRange(tr.getRange('C1:H25'))
    .setNumHeaders(1)
    .setOption('title', 'Protective factors by school year (class average, 1 to 5)')
    .setOption('vAxis', { minValue: 1, maxValue: 5 })
    .setOption('pointSize', 6)
    .setOption('useFirstColumnAsDomain', true)
    .setPosition(2, 14, 0, 0)
    .build();
  tr.insertChart(chart);

  SpreadsheetApp.getUi().alert('Setup complete. Next: Deploy > New deployment > Web app.');
}

/* ---------- Receive one submission ---------- */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse(e.postData.contents);
    var f = d.factors || {};
    var p = d.peers || {};

    // Validate everything; reject anything malformed instead of storing it
    var factorVals = FACTOR_IDS.map(function (id) {
      var v = Number(f[id]);
      if (!(v >= 1 && v <= 5)) throw new Error('bad factor ' + id);
      return Math.round(v * 100) / 100;
    });
    var close  = optionalInt(p.close, 0, 1);
    var active = optionalInt(p.active, 0, 7);
    var sleep  = optionalInt(p.sleep, 4, 10);
    var lonely = optionalInt(p.lonely, 0, 1);
    var section = String(d.section || '').replace(/[^A-Za-z0-9 \-]/g, '').slice(0, 20);
    var id = String(d.id || '');
    if (!/^[A-Za-z0-9-]{8,40}$/.test(id)) throw new Error('bad id');
    var version = String(d.v || '').slice(0, 20);
    // Statement ratings: optional (older page versions don't send them), all 15 or none
    var items = Array.isArray(d.items) && d.items.length === ITEM_FACTORS.length
      ? d.items.map(function (v) { return optionalInt(v, 1, 5); })
      : ITEM_FACTORS.map(function () { return ''; });
    if (items.some(function (v) { return v === ''; })) items = ITEM_FACTORS.map(function () { return ''; });

    var today = dateOnly(new Date());   // server date, no time of day
    lock.waitLock(10000);
    var sh = SpreadsheetApp.getActive().getSheetByName(RESPONSES);
    ensureColumns(sh);

    // Same submission ID = same student changing an answer: update that row
    var existing = sh.getLastRow() > 1
      ? sh.getRange(2, ID_COL, sh.getLastRow() - 1, 1).createTextFinder(id).matchEntireCell(true).findNext()
      : null;
    if (existing) {
      var r = existing.getRow();
      var kept = sh.getRange(r, 1, 1, 2).getValues()[0];   // keep the original date and school year
      var row = [kept[0], kept[1], section].concat(factorVals).concat([close, active, sleep, lonely, version, id]).concat(items);
      sh.getRange(r, 1, 1, row.length).setValues([row]);
    } else {
      sh.appendRow([today, schoolYear(today), section].concat(factorVals).concat([close, active, sleep, lonely, version, id]).concat(items));
    }
    CacheService.getScriptCache().removeAll(['stats', 'dash']);
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

/* ---------- Return class averages to the page ---------- */
function doGet(e) {
  var params = (e && e.parameter) || {};
  if (params.view === 'dashboard') return dashboard(params.key);

  var cache = CacheService.getScriptCache();
  var cached = cache.get('stats');
  if (cached) return ContentService.createTextOutput(cached).setMimeType(ContentService.MimeType.JSON);

  var sh = SpreadsheetApp.getActive().getSheetByName(RESPONSES);
  var rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 13).getValues() : [];
  var current = schoolYear(new Date());

  var years = {};
  rows.forEach(function (r) { (years[r[1]] = years[r[1]] || []).push(r); });

  var out = {
    ok: true,
    currentYear: current,
    thisYear: summarize(years[current] || []),
    allTime: summarize(rows),
    byYear: Object.keys(years).sort().map(function (y) {
      var s = summarize(years[y]);
      s.year = y;
      return s;
    })
  };
  var text = JSON.stringify(out);
  cache.put('stats', text, 60);   // refresh at most once a minute
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Instructor dashboard ---------- */
// Run once from the editor. Creates (or replaces) the key the dashboard asks for.
// Running it again makes a new key and the old one stops working.
function setDashboardKey() {
  var key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 32);
  PropertiesService.getScriptProperties().setProperty(KEY_PROP, key);
  CacheService.getScriptCache().remove('dash');
  var msg = 'Your dashboard key:\n\n' + key + '\n\nCopy it now and paste it into dashboard.html when it asks. ' +
    'Anyone with this key can see class averages (never individual rows). Run setDashboardKey again to replace it.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (x) { /* run from a trigger or API: the log has it */ }
}

function dashboard(key) {
  var stored = PropertiesService.getScriptProperties().getProperty(KEY_PROP);
  if (!stored) return json({ ok: false, error: 'no-key', message: 'Run setDashboardKey() in the Apps Script editor first.' });
  if (!safeEqual(String(key || ''), stored)) {
    Utilities.sleep(800);   // slow down guessing
    return json({ ok: false, error: 'bad-key', message: 'That key is not right.' });
  }

  var cache = CacheService.getScriptCache();
  var cached = cache.get('dash');
  if (cached) return ContentService.createTextOutput(cached).setMimeType(ContentService.MimeType.JSON);

  var rows = readRows();
  rows = rows.filter(function (r) { return r[0] instanceof Date && !isNaN(r[0]); });

  var out = {
    ok: true,
    minN: MIN_N,
    lowCutoff: LOW_CUTOFF,
    highCutoff: HIGH_CUTOFF,
    corrMinN: CORR_MIN_N,
    factorIds: FACTOR_IDS,
    itemFactors: ITEM_FACTORS,
    total: rows.length,
    semesters: groupFor(rows, semesterOf),
    years: groupFor(rows, function (r) { var y = String(r[1] || schoolYear(r[0])); return { key: y, label: y }; })
  };
  var text = JSON.stringify(out);
  if (text.length < 90000) cache.put('dash', text, 60);   // CacheService limit is 100 KB
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

// Group rows by term, then by section within each term. Aggregates only.
function groupFor(rows, keyFn) {
  var groups = {}, labels = {};
  rows.forEach(function (r) {
    var k = keyFn(r);
    labels[k.key] = k.label;
    (groups[k.key] = groups[k.key] || []).push(r);
  });
  return Object.keys(groups).sort().map(function (k) {
    var g = groups[k];
    var bySection = {};
    g.forEach(function (r) {
      var s = String(r[2] || '').trim() || '(no section)';
      (bySection[s] = bySection[s] || []).push(r);
    });
    var out = detail(g);
    out.key = k;
    out.label = labels[k];
    out.sections = Object.keys(bySection).sort().map(function (s) {
      var d = detail(bySection[s]);
      d.section = s;
      return d;
    });
    return out;
  });
}

function detail(rows) {
  var n = rows.length;
  if (n < MIN_N) return { n: n };

  var factors = {};
  FACTOR_IDS.forEach(function (id, i) {
    var vals = rows.map(function (r) { return Number(r[3 + i]); }).filter(function (v) { return !isNaN(v); });
    var m = mean(vals);
    var sd = vals.length > 1
      ? Math.sqrt(vals.reduce(function (a, v) { return a + (v - m) * (v - m); }, 0) / (vals.length - 1))
      : 0;
    factors[id] = {
      mean: round2(m),
      sd: round2(sd),
      low: pct(vals.filter(function (v) { return v < LOW_CUTOFF; }).length, vals.length),
      high: pct(vals.filter(function (v) { return v >= HIGH_CUTOFF; }).length, vals.length),
      lowest: 0
    };
  });

  // Each student's lowest factor (ties count for every tied factor): the class's most common growth areas
  rows.forEach(function (r) {
    var vals = FACTOR_IDS.map(function (_, i) { return Number(r[3 + i]); });
    var min = Math.min.apply(null, vals);
    FACTOR_IDS.forEach(function (id, i) { if (vals[i] === min) factors[id].lowest++; });
  });
  FACTOR_IDS.forEach(function (id) { factors[id].lowest = pct(factors[id].lowest, n); });

  // How each factor's averages are spread out: 8 bins of half a point (1–1.5, 1.5–2, … 4.5–5)
  var dist = {};
  FACTOR_IDS.forEach(function (id, i) {
    var vals = rows.map(function (r) { return Number(r[3 + i]); }).filter(function (v) { return v >= 1 && v <= 5; });
    dist[id] = histogram(vals, 8, function (v) { return Math.min(7, Math.floor((v - 1) * 2)); });
  });
  var sleepVals = rows.map(function (r) { return r[11]; }).filter(notBlank).map(Number);
  var activeVals = rows.map(function (r) { return r[10]; }).filter(notBlank).map(Number);

  return {
    n: n,
    factors: factors,
    peers: {
      close:   pctWhere(rows, 9,  function (v) { return v === 1; }),
      active5: pctWhere(rows, 10, function (v) { return v >= 5; }),
      sleep8:  pctWhere(rows, 11, function (v) { return v >= 8; }),
      lonely:  pctWhere(rows, 12, function (v) { return v === 1; })
    },
    dist: dist,
    sleepDist:  sleepVals.length >= MIN_N ? histogram(sleepVals, 7, function (v) { return v - 4; }) : { n: sleepVals.length },
    activeDist: activeVals.length >= MIN_N ? histogram(activeVals, 8, function (v) { return v; }) : { n: activeVals.length },
    items: itemStats(rows),
    corr: correlations(rows)
  };
}

/* ---------- Statement-level results (rows that include all 15 ratings) ---------- */
function itemStats(rows) {
  var k = ITEM_FACTORS.length;
  var full = rows.map(function (r) {
    var v = [];
    for (var j = 0; j < k; j++) v.push(r[ITEM_COL - 1 + j]);
    return v;
  }).filter(function (v) {
    return v.every(function (x) { return x !== '' && x !== null && !isNaN(Number(x)); });
  }).map(function (v) { return v.map(Number); });
  if (full.length < MIN_N) return { n: full.length };

  var each = [];
  for (var j = 0; j < k; j++) {
    var col = full.map(function (v) { return v[j]; });
    each.push({
      mean: round2(mean(col)),
      sd: round2(sdOf(col)),
      agree: pct(col.filter(function (x) { return x >= 4; }).length, col.length),
      disagree: pct(col.filter(function (x) { return x <= 2; }).length, col.length)
    });
  }
  // Cronbach's alpha for each factor (needs 2+ statements) and for all 15 together
  var alpha = {};
  FACTOR_IDS.forEach(function (id) {
    var idx = [];
    ITEM_FACTORS.forEach(function (f, j) { if (f === id) idx.push(j); });
    alpha[id] = cronbach(full, idx);
  });
  var all = ITEM_FACTORS.map(function (_, j) { return j; });
  return { n: full.length, each: each, alpha: alpha, alphaAll: cronbach(full, all) };
}

function cronbach(full, idx) {
  if (idx.length < 2 || full.length < 3) return null;
  var itemVar = idx.reduce(function (a, j) { return a + variance(full.map(function (v) { return v[j]; })); }, 0);
  var totVar = variance(full.map(function (v) { return idx.reduce(function (a, j) { return a + v[j]; }, 0); }));
  if (!totVar) return null;
  return round2(idx.length / (idx.length - 1) * (1 - itemVar / totVar));
}

/* ---------- Correlations among the six factors and the Part 2 answers ---------- */
// Pearson r for every pair, using the students who answered both. Pairs with fewer than
// CORR_MIN_N students return null.
var CORR_VARS = [
  { key: 'social', col: 3 }, { key: 'coping', col: 4 }, { key: 'health', col: 5 },
  { key: 'purpose', col: 6 }, { key: 'esteem', col: 7 }, { key: 'thinking', col: 8 },
  { key: 'close', col: 9 }, { key: 'active', col: 10 }, { key: 'sleep', col: 11 }, { key: 'lonely', col: 12 }
];
function correlations(rows) {
  var out = { keys: CORR_VARS.map(function (v) { return v.key; }), r: [], n: [] };
  for (var a = 0; a < CORR_VARS.length; a++) {
    for (var b = a + 1; b < CORR_VARS.length; b++) {
      var xs = [], ys = [];
      rows.forEach(function (r) {
        var x = r[CORR_VARS[a].col], y = r[CORR_VARS[b].col];
        if (notBlank(x) && notBlank(y) && !isNaN(Number(x)) && !isNaN(Number(y))) { xs.push(Number(x)); ys.push(Number(y)); }
      });
      out.n.push(xs.length);
      out.r.push(xs.length >= CORR_MIN_N ? pearson(xs, ys) : null);
    }
  }
  return out;   // r and n list the pairs in order (0,1), (0,2) … (8,9)
}
function pearson(xs, ys) {
  var mx = mean(xs), my = mean(ys), sxy = 0, sxx = 0, syy = 0;
  for (var i = 0; i < xs.length; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); syy += (ys[i] - my) * (ys[i] - my);
  }
  return sxx && syy ? round2(sxy / Math.sqrt(sxx * syy)) : null;
}

function histogram(vals, bins, binOf) {
  var counts = [];
  for (var i = 0; i < bins; i++) counts.push(0);
  vals.forEach(function (v) { var b = binOf(v); if (b >= 0 && b < bins) counts[b]++; });
  return { n: vals.length, pct: counts.map(function (c) { return pct(c, vals.length); }) };
}

// Fall = YEAR_STARTS_MONTH to December; Spring = January to the month before.
function semesterOf(r) {
  var tz = Session.getScriptTimeZone();
  var y = Number(Utilities.formatDate(r[0], tz, 'yyyy'));
  var m = Number(Utilities.formatDate(r[0], tz, 'M'));
  return m >= YEAR_STARTS_MONTH
    ? { key: y + '-2', label: 'Fall ' + y }
    : { key: y + '-1', label: 'Spring ' + y };
}

function pct(hits, total) { return total ? Math.round(hits / total * 1000) / 10 : null; }

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------- Helpers ---------- */
function summarize(rows) {
  var n = rows.length;
  if (n < MIN_N) return { n: n };      // too few to share without risking identification

  var factors = {};
  FACTOR_IDS.forEach(function (id, i) {
    factors[id] = round2(mean(rows.map(function (r) { return r[3 + i]; })));
  });
  return {
    n: n,
    factors: factors,
    peers: {
      close:   pctWhere(rows, 9,  function (v) { return v === 1; }),
      active5: pctWhere(rows, 10, function (v) { return v >= 5; }),
      sleep8:  pctWhere(rows, 11, function (v) { return v >= 8; }),
      lonely:  pctWhere(rows, 12, function (v) { return v === 1; })
    }
  };
}

function pctWhere(rows, col, test) {
  var vals = rows.map(function (r) { return r[col]; }).filter(function (v) { return v !== '' && v !== null; });
  if (vals.length < MIN_N) return { n: vals.length };
  var hits = vals.filter(function (v) { return test(Number(v)); }).length;
  return { n: vals.length, pct: Math.round(hits / vals.length * 1000) / 10 };
}

function notBlank(v) { return v !== '' && v !== null && v !== undefined; }
function variance(arr) {
  if (arr.length < 2) return 0;
  var m = mean(arr);
  return arr.reduce(function (a, v) { return a + (v - m) * (v - m); }, 0) / (arr.length - 1);
}
function sdOf(arr) { return Math.sqrt(variance(arr)); }

// Read every response row, padded to the full width so older rows (no statement columns) still work
function readRows() {
  var sh = SpreadsheetApp.getActive().getSheetByName(RESPONSES);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var width = Math.min(ALL_HEADERS.length, sh.getLastColumn());
  return sh.getRange(2, 1, last - 1, width).getValues().map(function (r) {
    while (r.length < ALL_HEADERS.length) r.push('');
    return r;
  });
}
// New Sheets have 26 columns (A to Z); the statement ratings run to column AD
function ensureColumns(sh) {
  var need = ALL_HEADERS.length - sh.getMaxColumns();
  if (need > 0) sh.insertColumnsAfter(sh.getMaxColumns(), need);
}

function mean(arr) {
  var nums = arr.map(Number).filter(function (v) { return !isNaN(v); });
  return nums.length ? nums.reduce(function (a, b) { return a + b; }, 0) / nums.length : null;
}
function round2(v) { return v === null ? null : Math.round(v * 100) / 100; }

function optionalInt(v, min, max) {
  if (v === null || v === undefined || v === '') return '';
  var n = Number(v);
  if (!(n === Math.floor(n) && n >= min && n <= max)) throw new Error('bad value');
  return n;
}

function schoolYear(date) {
  var tz = Session.getScriptTimeZone();
  var y = Number(Utilities.formatDate(date, tz, 'yyyy'));
  var m = Number(Utilities.formatDate(date, tz, 'M'));
  var start = m >= YEAR_STARTS_MONTH ? y : y - 1;
  return start + '-' + String(start + 1).slice(2);
}

function dateOnly(date) {
  var tz = Session.getScriptTimeZone();
  return Utilities.parseDate(Utilities.formatDate(date, tz, 'yyyy-MM-dd'), tz, 'yyyy-MM-dd');
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
