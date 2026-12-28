// Asili care desk: backup into this Google Sheet.
// The desk sends every new entry, change and deletion here. Deleted entries are kept and marked "Deleted".
const KEY = '__KEY__';
const BASE = [['_id', 'Entry ID'], ['_state', 'In the desk'], ['_at', 'Logged at'], ['_by', 'Logged by'], ['_eat', 'Last changed at'], ['_eby', 'Last changed by']];

function doGet() { return out({ ok: true }); }

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return out({ ok: false, error: 'Bad request' }); }
  if (!b || b.key !== KEY) return out({ ok: false, error: 'Wrong key: copy the script again from the desk' });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet(), schema = b.schema || {}, byCat = {}, hist = [];
    (b.items || []).forEach(function (it) {
      if (it.t === 'hist') hist.push(it);
      else if (it.t === 'entry') (byCat[it.cat] = byCat[it.cat] || []).push(it);
    });
    Object.keys(byCat).forEach(function (cat) { writeEntries(ss, cat, schema[cat], byCat[cat]); });
    if (hist.length) writeHist(ss, hist, schema);
    return out({ ok: true, n: (b.items || []).length });
  } finally { lock.releaseLock(); }
}

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function cellVal(v) {
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return v;
  const s = String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function when(v) { if (!v) return ''; const d = new Date(v); return isNaN(d) ? String(v) : d; }

function writeEntries(ss, cat, sc, items) {
  const name = (sc && sc.name ? sc.name : cat).slice(0, 90);
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const props = PropertiesService.getDocumentProperties(), pk = 'cols:' + name;
  let keys = JSON.parse(props.getProperty(pk) || '[]');
  const labels = {};
  BASE.concat(sc && sc.fields ? sc.fields : []).forEach(function (f) { labels[f[0]] = f[1]; });
  const want = BASE.map(function (f) { return f[0]; }).concat(sc && sc.fields ? sc.fields.map(function (f) { return f[0]; }) : []);
  items.forEach(function (it) { Object.keys(it.data || {}).forEach(function (k) { if (want.indexOf(k) < 0) want.push(k); }); });
  let grew = false;
  want.forEach(function (k) { if (keys.indexOf(k) < 0) { keys.push(k); grew = true; } });
  if (grew || sh.getLastRow() === 0) {
    props.setProperty(pk, JSON.stringify(keys));
    sh.getRange(1, 1, 1, keys.length).setValues([keys.map(function (k) { return labels[k] || k; })]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  // keep only the latest version of each entry in this batch
  const last = {};
  items.forEach(function (it) { last[it.id] = it; });
  const rowOf = {}, lr = sh.getLastRow();
  if (lr >= 2) sh.getRange(2, 1, lr - 1, 1).getValues().forEach(function (r, i) { if (r[0]) rowOf[r[0]] = i + 2; });
  const fresh = [];
  Object.keys(last).forEach(function (id) {
    const it = last[id], d = it.data || {};
    const vals = keys.map(function (k) {
      if (k === '_id') return id;
      if (k === '_state') return it.deleted ? 'Deleted' : 'Active';
      if (k === '_at') return when(it.at);
      if (k === '_by') return it.by || '';
      if (k === '_eat') return when(it.eat);
      if (k === '_eby') return it.eby || '';
      return cellVal(d[k]);
    });
    if (rowOf[id]) sh.getRange(rowOf[id], 1, 1, keys.length).setValues([vals]);
    else fresh.push(vals);
  });
  if (fresh.length) sh.getRange(sh.getLastRow() + 1, 1, fresh.length, keys.length).setValues(fresh);
}

function writeHist(ss, hist, schema) {
  let sh = ss.getSheetByName('Edit history');
  if (!sh) {
    sh = ss.insertSheet('Edit history');
    sh.getRange(1, 1, 1, 6).setValues([['When', 'Who', 'Action', 'List', 'Order', 'What changed']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  const rows = hist.map(function (h) {
    const sc = schema[h.cat] || {}, lab = {};
    (sc.fields || []).forEach(function (f) { lab[f[0]] = f[1]; });
    const ch = Object.keys(h.changes || {}).map(function (k) {
      const p = h.changes[k] || [], a = p[0], b = p[1], show = function (v) { return v === true ? 'Yes' : v === false ? 'No' : (v === null || v === undefined || v === '') ? 'empty' : String(v); };
      if (h.action === 'edited') return (lab[k] || k) + ': ' + show(a) + ' → ' + show(b);
      return (lab[k] || k) + ': ' + show(h.action === 'added' ? b : a);
    }).join('\n');
    const act = { added: 'Added', edited: 'Changed', deleted: 'Deleted' }[h.action] || h.action;
    return [when(h.at), h.who || '', act, sc.name || h.cat || '', cellVal(h.ref || ''), cellVal(ch)];
  });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, 6).setValues(rows);
}
