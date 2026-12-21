import { CONFIG } from './config.js';
import { extractPdf } from './extract.js';
import { cleanAndSection } from './clean.js';
import { generateRulePairs } from './rules.js';
import { cleanDataset } from './quality.js';
import { balancePairs } from './balance.js';
import { toJson, toJsonl } from './export.js';
import { splitPairs } from './split.js';
import { parseAuthored, selectHeldOut, authoredPairs } from './authored.js';

const $ = (id) => document.getElementById(id);
const fileInput = $('pdfFile');
const stopBtn = $('stopBtn');
const progressWrap = $('progressWrap');
const barFill = $('barFill');
const progressText = $('progressText');
const statusEl = $('status');
const notesEl = $('notes');
const fileList = $('fileList');
const dlTrain = $('dlTrain');
const dlVal = $('dlVal');
const valPercent = $('valPercent');
const fileFormat = $('fileFormat');
const splitInfo = $('splitInfo');
const typeInfo = $('typeInfo');
const authoredFile = $('authoredFile');
const authoredRepeat = $('authoredRepeat');
const holdOut = $('holdOut');
const authoredInfo = $('authoredInfo');
const dlHold = $('dlHold');
const includeMeta = $('includeMeta');
const preview = $('preview');
const useSections = $('useSections');
const useFacts = $('useFacts');
const useThreads = $('useThreads');
const dataFormat = $('dataFormat');
const balanceOn = $('balanceOn');

const PREVIEW_LIMIT = 20;   // mixed view
const FILTER_LIMIT = 50;    // when one rule is selected
const FACT_RULES = new Set(['what', 'consequence', 'why', 'quantity']);
const RULE_ORDER = ['what', 'consequence', 'why', 'quantity', 'abbreviation', 'section', 'abstract', 'followup'];

let rawPairs = [];          // everything the rules produced
let repairedSections = 0;
let quality = { pairs: [], rejected: [], tally: {} };
let balance = { pairs: [], trimmed: [], cap: null, median: null, perPaper: [] };
let allPairs = [];          // final dataset = quality-checked and balanced
let fileCount = 0;
let stopRequested = false;
let split = { train: [], validation: [], by: 'none' };
let heldPairs = [];                // authored examples kept out of training, for testing
let authored = { name: '', examples: [], errors: [], drafts: 0 };

// ---------- preview filter (created here, so index.html needs no change) ----------
const filterBar = document.createElement('label');
filterBar.className = 'check';
filterBar.hidden = true;
filterBar.append(document.createTextNode('Show in preview: '));
const filterSel = document.createElement('select');
filterBar.appendChild(filterSel);
preview.parentNode.insertBefore(filterBar, preview);

function rebuildFilter() {
  const counts = {};
  for (const p of allPairs) counts[p.meta.rule] = (counts[p.meta.rule] || 0) + 1;
  const prev = filterSel.value;
  filterSel.textContent = '';
  const opt = (value, text) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    filterSel.appendChild(o);
  };
  opt('mixed', `Mixed sample (${allPairs.length} pairs in the dataset)`);
  for (const rule of RULE_ORDER) {
    if (counts[rule]) opt(rule, `${rule} only (${counts[rule]})`);
  }
  if (quality.rejected.length) opt('rejected', `REJECTED by quality checks (${quality.rejected.length})`);
  if (balance.trimmed.length) opt('trimmed', `TRIMMED by balancing (${balance.trimmed.length})`);
  filterSel.value = [...filterSel.options].some((o) => o.value === prev) ? prev : 'mixed';
  filterBar.hidden = !rawPairs.length;
}

filterSel.addEventListener('change', renderPreview);

// ---------- helpers ----------
const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.className = isError ? 'error' : '';
}

function download(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- quality + balance notes ----------
function updateNotes() {
  if (!rawPairs.length) { notesEl.textContent = ''; return; }
  const rej = Object.entries(quality.tally).sort((a, b) => b[1] - a[1]);
  const threads = new Map();
  for (const p of allPairs) threads.set(p.meta.threadId, Math.max(threads.get(p.meta.threadId) || 0, p.meta.turn || 1));
  const multi = [...threads.values()].filter((n) => n > 1).length;
  let t = `Dataset: ${allPairs.length} answers in ${threads.size} conversations (${multi} with follow-up questions)\n` +
    `Quality check: ${rawPairs.length} generated, ${quality.pairs.length} kept, ${quality.rejected.length} rejected` +
    (repairedSections ? `, ${repairedSections} sections cleaned (debris, repeated text or cut-off fragments removed)` : '');
  if (rej.length) t += `\n  Rejected: ${rej.map(([k, v]) => `${v}x ${k}`).join(', ')}`;

  if (!balanceOn.checked) {
    t += '\nBalance: off';
  } else if (balance.cap === null) {
    t += '\nBalance: not needed (fewer than 2 papers)';
  } else if (!balance.trimmed.length) {
    t += `\nBalance: every paper is within the cap of ${balance.cap} pairs (median ${balance.median})`;
  } else {
    const top = balance.perPaper.slice(0, 4).map((x) => `${x.paperId}: ${x.before} to ${x.after}`).join('; ');
    t += `\nBalance: no paper may exceed ${balance.cap} pairs (median ${balance.median}). Trimmed ${balance.trimmed.length} pairs from ${balance.perPaper.length} paper(s) (${top}). Every section keeps its best pair first.`;
  }
  notesEl.textContent = t;
}

// ---------- train / validation split ----------
const readFraction = () => {
  const n = parseFloat(valPercent.value);
  return Number.isFinite(n) ? Math.min(50, Math.max(0, n)) / 100 : 0.1;
};

// ---------- authored examples ----------
function authoredSets() {
  const copies = Math.min(10, Math.max(1, parseInt(authoredRepeat.value, 10) || 1));
  const sel = holdOut.checked ? selectHeldOut(authored.examples, 1) : { train: authored.examples, held: [], mode: 'off' };
  return {
    copies,
    mode: sel.mode,
    nTrain: sel.train.length,
    nHeld: sel.held.length,
    trainPairs: authoredPairs(sel.train, copies, CONFIG.schemaVersion, 'train'),
    heldPairs: authoredPairs(sel.held, 1, CONFIG.schemaVersion, 'heldout'),
  };
}

function updateAuthoredInfo() {
  if (!authored.name) { authoredInfo.textContent = ''; return; }
  const a = authoredSets();
  const by = {};
  authored.examples.forEach((e) => { by[e.type] = (by[e.type] || 0) + 1; });
  let t = `${authored.name}: ${authored.examples.length} reviewed examples read` +
    (authored.drafts ? `, ${authored.drafts} draft(s) skipped` : '') +
    (authored.examples.length ? ` (${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')})` : '');
  if (authored.examples.length) {
    t += `\nIn training: ${a.nTrain} examples x ${a.copies} = ${a.trainPairs.length} records.`;
    t += a.nHeld
      ? ` Held out for testing: ${a.nHeld} (${a.mode === 'marked' ? 'the ones marked "holdout: yes"' : 'one per type, chosen automatically'}).`
      : ' Nothing held out.';
  }
  if (authored.errors.length) t += `\nNot used (${authored.errors.length}):\n  - ${authored.errors.join('\n  - ')}`;
  authoredInfo.textContent = t;
}

authoredFile.addEventListener('change', async () => {
  const f = authoredFile.files[0];
  if (!f) return;
  try {
    const r = parseAuthored(await f.text());
    authored = { name: f.name, examples: r.examples, errors: r.errors, drafts: r.drafts };
  } catch (err) {
    console.error(err);
    authored = { name: f.name, examples: [], errors: [`could not read the file: ${err.message}`], drafts: 0 };
  }
  updateAuthoredInfo();
  updateSplit();
});
authoredRepeat.addEventListener('input', () => { updateAuthoredInfo(); updateSplit(); });
holdOut.addEventListener('change', () => { updateAuthoredInfo(); updateSplit(); });

function updateSplit() {
  const a = authored.name ? authoredSets() : { trainPairs: [], heldPairs: [], copies: 1 };
  heldPairs = a.heldPairs;
  dlHold.disabled = !heldPairs.length;

  if (!allPairs.length && !a.trainPairs.length) {
    split = { train: [], validation: [], by: 'none' };
    splitInfo.textContent = '';
    typeInfo.textContent = '';
    dlTrain.disabled = true;
    dlVal.disabled = true;
    return;
  }

  // authored examples all go to training; the validation share comes from the paper-based data only
  const base = allPairs.length ? splitPairs(allPairs, readFraction()) : { train: [], validation: [], by: 'none' };
  split = { train: [...base.train, ...a.trainPairs], validation: base.validation, by: base.by };

  const where = { section: 'by section', paper: 'by paper', conversation: 'by conversation', pair: 'pair by pair', none: '' }[split.by];
  splitInfo.textContent =
    `Training: ${split.train.length} pairs` + (a.trainPairs.length ? ` (${a.trainPairs.length} authored)` : '') +
    (split.validation.length
      ? ` | Validation: ${split.validation.length} pairs (split ${where}, so the validation text is never in the training file)`
      : ' | No validation file (set a share above 0%)') +
    (heldPairs.length ? ` | Held-out test examples: ${heldPairs.length}` : '');

  // how many answers of each shape the training file contains
  const types = {};
  for (const p of split.train) { const k = p.meta.response_type || 'other'; types[k] = (types[k] || 0) + 1; }
  typeInfo.textContent = 'Answer types in the training file: ' +
    Object.entries(types).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', ');

  dlTrain.disabled = !split.train.length;
  dlVal.disabled = !split.validation.length;
}

valPercent.addEventListener('input', updateSplit);

function saveFile(kind) {
  const list = kind === 'train' ? split.train : kind === 'heldout' ? heldPairs : split.validation;
  if (!list.length) return;
  const jsonl = fileFormat.value === 'jsonl';
  const fmtName = dataFormat.value;
  const body = jsonl ? toJsonl(list, includeMeta.checked, fmtName) : toJson(list, includeMeta.checked, fmtName);
  const label = { train: 'train', validation: 'validation', heldout: 'heldout_test' }[kind];
  download(
    `dataset_${fileCount}papers_${fmtName}_${label}_${list.length}pairs.${jsonl ? 'jsonl' : 'json'}`,
    body,
    jsonl ? 'application/jsonl' : 'application/json'
  );
}

dlTrain.addEventListener('click', () => saveFile('train'));
dlVal.addEventListener('click', () => saveFile('validation'));
dlHold.addEventListener('click', () => saveFile('heldout'));

// ---------- finalize: quality checks, then balancing, then everything that depends on them ----------
function applyBalance() {
  balance = balanceOn.checked
    ? balancePairs(quality.pairs, CONFIG.balance)
    : { pairs: quality.pairs, trimmed: [], cap: null, median: null, perPaper: [] };
  allPairs = balance.pairs;
  rebuildFilter();
  renderPreview();
  updateSplit();
  updateNotes();
}

function finalize() {
  quality = cleanDataset(rawPairs, CONFIG.quality);
  applyBalance();
}

balanceOn.addEventListener('change', () => { if (rawPairs.length) applyBalance(); });

// ---------- preview ----------
// Mixed view: up to 12 sentence-level pairs first, then fill with the rest
function pickMixed(list) {
  const sent = list.filter((p) => FACT_RULES.has(p.meta.rule));
  const rest = list.filter((p) => !FACT_RULES.has(p.meta.rule));
  const nSent = Math.min(12, sent.length);
  return [...sent.slice(0, nSent), ...rest.slice(0, PREVIEW_LIMIT - nSent)];
}

function renderPreview() {
  preview.textContent = '';
  const mode = filterSel.value || 'mixed';

  // items = { pair, tag, note }
  let items;
  let total;
  if (mode === 'rejected') {
    total = quality.rejected.length;
    items = quality.rejected.slice(0, FILTER_LIMIT).map((x) => ({ pair: x.pair, tag: 'rejected', note: `Rejected because: ${x.reasons.join('; ')}` }));
  } else if (mode === 'trimmed') {
    total = balance.trimmed.length;
    items = balance.trimmed.slice(0, FILTER_LIMIT).map((p) => ({ pair: p, tag: p.meta.rule, note: `Trimmed to balance ${p.meta.paperId}` }));
  } else {
    const pool = mode === 'mixed' ? allPairs : allPairs.filter((p) => p.meta.rule === mode);
    total = pool.length;
    const shown = mode === 'mixed' ? pickMixed(allPairs) : pool.slice(0, FILTER_LIMIT);
    items = shown.map((p) => ({ pair: p, tag: p.meta.rule, note: '' }));
  }

  items.forEach(({ pair, tag, note }, i) => {
    const d = document.createElement('details');
    d.className = 'pair';
    d.open = i === 0;
    const s = document.createElement('summary');
    const t = document.createElement('span');
    t.className = 'tag';
    t.textContent = tag;
    s.append(t, document.createTextNode(pair.input));
    d.appendChild(s);
    if (pair.history && pair.history.length) {
      const h = document.createElement('p');
      h.className = 'hist';
      h.textContent = 'Earlier in this conversation:\n' + pair.history.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n');
      d.appendChild(h);
    }
    if (note) {
      const n = document.createElement('p');
      n.className = 'note';
      n.textContent = note;
      d.appendChild(n);
    }
    const out = document.createElement('p');
    out.textContent = pair.output;
    d.appendChild(out);
    preview.appendChild(d);
  });

  if (total > items.length) {
    const more = document.createElement('p');
    more.textContent = `Showing ${items.length} of ${total}. The download has all pairs in the dataset.`;
    preview.appendChild(more);
  }
}

function addRow(text, cls) {
  const li = document.createElement('li');
  li.textContent = text;
  li.className = cls;
  fileList.appendChild(li);
  fileList.scrollTop = fileList.scrollHeight;
  return li;
}

function setProgress(done, total, t0, label) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  barFill.style.width = pct + '%';
  const elapsed = Date.now() - t0;
  const eta = done > 0 ? (elapsed / done) * (total - done) : null;
  progressText.textContent =
    `File ${Math.min(done + 1, total)}/${total} (${pct}% done) | pairs so far: ${rawPairs.length} | ` +
    `elapsed ${fmt(elapsed)}${eta !== null ? ` | ETA ~${fmt(eta)}` : ''}` +
    (label ? `\n${label}` : '');
}

async function processFile(file, opts) {
  const extracted = await extractPdf(file);
  const cleaned = cleanAndSection(extracted, CONFIG.clean);
  if (!cleaned.sections.length) {
    throw new Error('no sections found (scanned PDF or unusual layout)');
  }
  const res = generateRulePairs(cleaned, CONFIG, opts);
  if (!res.pairs.length) throw new Error('no pairs produced');
  return {
    pairs: res.pairs,
    pages: extracted.pages.length,
    byRule: res.stats.byRule,
    repaired: res.stats.repaired,
    sections: cleaned.sections.length,
    mode: cleaned.debug.mode,
  };
}

async function runBatch(files) {
  const sec = useSections.checked;
  const opts = { abstract: sec, sections: sec, facts: useFacts.checked, threads: useThreads.checked };

  rawPairs = [];
  repairedSections = 0;
  quality = { pairs: [], rejected: [], tally: {} };
  balance = { pairs: [], trimmed: [], cap: null, median: null, perPaper: [] };
  allPairs = [];
  fileCount = 0;
  stopRequested = false;
  fileList.textContent = '';
  preview.textContent = '';
  filterBar.hidden = true;
  updateSplit();
  updateNotes();
  setStatus('');
  progressWrap.hidden = false;
  fileInput.disabled = true;
  stopBtn.disabled = false;

  const t0 = Date.now();
  const totals = {};
  let ok = 0;
  let failed = 0;
  let done = 0;

  for (const file of files) {
    if (stopRequested) break;
    setProgress(done, files.length, t0, `Reading ${file.name}...`);
    const row = addRow(`${file.name}: reading...`, 'work');
    const f0 = performance.now();
    try {
      const r = await processFile(file, opts);
      rawPairs.push(...r.pairs);
      repairedSections += r.repaired;
      for (const [k, v] of Object.entries(r.byRule)) totals[k] = (totals[k] || 0) + v;
      ok++;
      const rules = Object.entries(r.byRule).map(([k, v]) => `${k} ${v}`).join(', ');
      row.textContent =
        `${file.name}: ${r.pairs.length} pairs (${r.pages} pages, ${r.sections} sections, headings: ${r.mode}, ${((performance.now() - f0) / 1000).toFixed(1)}s)\n   ${rules}`;
      row.className = 'ok';
    } catch (err) {
      console.error(file.name, err);
      failed++;
      row.textContent = `${file.name}: FAILED, ${err.message}`;
      row.className = 'fail';
    }
    done++;
    fileCount = ok;
    setProgress(done, files.length, t0, '');
  }

  barFill.style.width = Math.round((done / files.length) * 100) + '%';
  progressText.textContent = stopRequested ? 'Stopped.' : 'Finished.';
  fileInput.disabled = false;
  stopBtn.disabled = true;
  stopBtn.textContent = 'Stop';

  if (rawPairs.length) finalize();

  const byRule = Object.entries(totals).map(([k, v]) => `${k}: ${v}`).join(' | ');
  setStatus(
    `${files.length} file${files.length === 1 ? '' : 's'} selected | ${done} processed: ${ok} ok, ${failed} failed` +
    (stopRequested ? `, ${files.length - done} skipped (stopped)` : '') +
    ` | ${rawPairs.length} pairs generated, ${allPairs.length} in the final dataset | ${fmt(Date.now() - t0)}` +
    (byRule ? `\nGenerated by rule: ${byRule}` : ''),
    ok === 0
  );
}

fileInput.addEventListener('change', () => {
  const files = [...fileInput.files].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!files.length) return;
  fileInput.value = ''; // lets you pick the same files again with different options
  if (!useSections.checked && !useFacts.checked) {
    setStatus('Tick at least one pair type.', true);
    return;
  }
  runBatch(files).catch((err) => {
    console.error(err);
    setStatus('Error: ' + err.message, true);
    fileInput.disabled = false;
    stopBtn.disabled = true;
  });
});

stopBtn.addEventListener('click', () => {
  stopRequested = true;
  stopBtn.disabled = true;
  stopBtn.textContent = 'Stopping after this file...';
});
