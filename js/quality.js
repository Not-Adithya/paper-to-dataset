// Lightweight rule-based quality control. No AI. Pure functions, no DOM.
//   repairAnswer  - cleans long answers: removes debris sentences, repeated text and cut-off fragments
//   checkPair     - flags malformed pairs and obvious question/answer mismatches
//   cleanDataset  - runs checkPair over everything and removes duplicates and conflicting questions

import { splitSentences } from './sentences.js';
import { headingPlausible } from './clean.js';

// ---------- shared helpers ----------

const stripNumber = (h) => String(h).replace(/^\d+(?:\.\d+)*\.?\s*/, '').trim();
const norm = (s) => String(s).replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim();
const key = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Share of characters that are neither letters, digits, spaces nor ordinary punctuation
export function symbolRatio(t) {
  const bad = (t.match(/[^A-Za-z0-9\s.,;:'"()%\/\-–—’“”?!+°μ±×−$]/g) || []).length;
  return bad / Math.max(1, t.length);
}

// ---------- debris detection ----------

const COUNTRIES = 'China|USA|United States|Germany|France|Italy|Spain|India|Japan|Korea|UK|United Kingdom|Canada|Australia|Brazil|Netherlands|Sweden|Norway|Denmark|Finland|Poland|Portugal|Iran|Turkey|Singapore|Taiwan|Lithuania|Switzerland|Austria|Belgium|Greece|Egypt|Saudi Arabia|Malaysia';

const DEBRIS = [
  ['affiliation', new RegExp(`\\b(?:Department|Faculty|School|Institute|Laboratory|College|University|Centre|Center)\\s+(?:of|for)\\b[^.]{0,140}\\b(?:${COUNTRIES})\\b`, 'i')],
  ['email', /[\w.+-]+@[\w-]+\.[\w.-]+/],
  ['link', /https?:\/\/|\bwww\.|\bdoi\s*:|\b10\.\d{4,}\//i],
  ['journal text', /\b(?:all rights reserved|creative commons|licensee|open access article|downloaded from|MDPI|Elsevier B\.?V\.?|Springer Nature|John Wiley|Taylor & Francis)\b|©/i],
  ['author contributions', /(?:Conceptuali[sz]ation|Methodology|Software|Validation|Formal analysis|Investigation|Resources|Data curation|Visuali[sz]ation|Supervision|Project administration|Funding acquisition),\s*[A-Z]\.[A-Z]/],
  ['caption', /^(?:Figure|Fig\.|Table|Scheme)\s*[A-Z]?\d+[A-Za-z]?\s*[.:]/],
  ['page furniture', /\bPage\s+\d+\s+of\s+\d+\b|\b\d+\s+of\s+\d+\s*$|\b[A-Z][A-Za-z.&]+(?:\s[A-Z][A-Za-z.&]+){0,3}\s+(?:19|20)\d{2},\s*\d{1,3},\s*\d{1,6}\b|\b(?:Received|Revised|Accepted|Published)\s*:|\b(?:Received|Revised|Accepted|Published)\s+(?:on\s+)?\d{1,2}\s+[A-Z][a-z]+\s+(?:19|20)\d{2}/],
  ['funding text', /\b(?:was|were|is)\s+(?:partly\s+|partially\s+)?(?:funded|supported|sponsored)\s+by\b|\bgrant\s+(?:number|no\.?)\b/i],
  ['keywords or ORCID', /\bORCID\b|\bKeywords?\s*:/i],
];

export function debrisReason(text) {
  for (const [name, re] of DEBRIS) if (re.test(text)) return name;
  return null;
}

// ---------- repair (long answers) ----------

const CAPTION_LABEL = /^(?:Figure|Fig\.|Table|Scheme)\s*[A-Z]?\d+[A-Za-z]?\s*[.:]?$/;
const STARTS_BADLY = (s) => /^[a-z]/.test(s) || /^(?:and|or|but|which|whereas|while|because|thus|hence)\b/i.test(s);
const ENDS_BADLY = (s) => !/[.!?]["”’)\]]?$/.test(s);

export function repairAnswer(text) {
  const original = String(text);
  const notes = { debris: 0, repeats: 0, fragments: 0 };
  const seen = new Set();
  const paras = [];

  for (const para of original.split(/\n\n+/)) {
    const kept = [];
    let skipNext = false;
    for (const raw of splitSentences(para)) {
      let s = raw.trim();
      if (!s) continue;

      if (CAPTION_LABEL.test(s)) { notes.debris++; skipNext = true; continue; }   // "Fig. 3." ...
      if (skipNext) { skipNext = false; notes.debris++; continue; }                // ...and the caption text after it

      const dbl = s.match(/^(.{20,}?)\s+\1$/s);              // the same sentence pasted twice in a row
      if (dbl) { s = dbl[1]; notes.repeats++; }

      if (debrisReason(s)) { notes.debris++; continue; }
      if (s.split(/\s+/).length < 3) { notes.fragments++; continue; }   // "Fig. 2", "(a)", stray labels

      const k = key(s);
      if (k.length >= 25) {
        if (seen.has(k)) { notes.repeats++; continue; }
        seen.add(k);
      }
      kept.push(s);
    }
    if (kept.length) paras.push(kept);
  }

  const total = () => paras.reduce((n, a) => n + a.length, 0);
  const first = () => paras[0][0];
  const last = () => paras[paras.length - 1][paras[paras.length - 1].length - 1];

  while (total() > 1 && STARTS_BADLY(first())) {           // text that begins mid-sentence
    paras[0].shift();
    if (!paras[0].length) paras.shift();
    notes.fragments++;
  }
  while (total() > 1 && ENDS_BADLY(last())) {              // text that is cut off at the end
    const lp = paras[paras.length - 1];
    lp.pop();
    if (!lp.length) paras.pop();
    notes.fragments++;
  }

  const out = paras.map((a) => a.join(' ')).join('\n\n').trim();
  return { text: out, notes, changed: out !== original.trim() };
}

// ---------- pair checks ----------

const TOPIC_STOP = new Set(['results', 'result', 'method', 'methods', 'methodology', 'analysis', 'discussion', 'section', 'introduction', 'conclusion', 'conclusions', 'overview', 'general', 'proposed', 'using', 'based']);

// Longest-run duplicate detector: how many times does one 8-word sequence occur? (natural prose almost never repeats 8 words)
function repeatedPhrases(text) {
  const w = key(text).split(' ');
  const counts = new Map();
  let max = 0;
  for (let i = 0; i + 8 <= w.length; i++) {
    const g = w.slice(i, i + 8).join(' ');
    const c = (counts.get(g) || 0) + 1;
    counts.set(g, c);
    if (c > max) max = c;
  }
  return max;
}

// Does the answer plausibly belong to the question? Deliberately lenient: only obvious mismatches fail.
function sectionMismatch(input, output, section, lead) {
  const q = input.toLowerCase();
  const a = output.toLowerCase();

  const hook = input.match(/passage that begins "([^"]+)…"/);
  if (hook && !norm(output).toLowerCase().startsWith(norm(hook[1]).toLowerCase().slice(0, 40))) {
    return 'answer does not match the quoted passage';
  }
  if (lead) return null;                                   // a lead answer is only the opening of the section
  if (/key contributions/.test(q) && !/contribut|propos|novel|present|introduc|develop|demonstrat|show/.test(a)) return 'not a contributions text';
  if (/describe the dataset/.test(q) && !/\b(?:data|dataset|corpus|samples?|collected|recorded|measurements?|specimens?|images?|subjects)\b/.test(a)) return 'not a dataset text';
  if (/what results does/.test(q) && !(/\d/.test(a) || /result|show|achiev|accura|perform|error|improv|observ|found|higher|lower|compar/.test(a))) return 'not a results text';
  if (/describe the methodology/.test(q) && !/method|approach|model|network|algorithm|technique|procedure|system|setup|experiment|measure|propos|using|used/.test(a)) return 'not a methods text';
  if (/conclusions, limitations/.test(q) && !/conclu|future|limit|work|show|demonstrat|found|propos|result/.test(a)) return 'not a conclusions text';
  if (/what problem does the paper/.test(q) && !/problem|challenge|need|however|aim|motivat|propos|paper|study|work|goal|purpose|objective|investigat|research|review|recent|growing|increasing|important|widely/.test(a)) return 'not an introduction text';

  if (section && section !== 'unlabeled') {
    const words = (stripNumber(section).toLowerCase().match(/[a-z]{5,}/g) || []).filter((w) => !TOPIC_STOP.has(w));
    if (words.length >= 2 && !words.some((w) => a.includes(w.slice(0, 5)))) return 'answer never mentions the section topic';
  }
  return null;
}

export function checkPair(p, cfg) {
  const { input, output } = p;
  const meta = p.meta || {};
  const rule = meta.rule;
  const history = Array.isArray(p.history) ? p.history : [];
  if (typeof input !== 'string' || typeof output !== 'string' || !input.trim() || !output.trim()) return ['empty field'];

  const r = [];
  const follow = rule === 'followup';
  const isLong = rule === 'section' || rule === 'abstract';

  if (!follow && input.length < cfg.minQuestionChars) r.push('question too short');
  if (input.length > cfg.maxQuestionChars) r.push('question too long');
  const minLen = follow
    ? (meta.followup === 'abbr' ? cfg.minAbbrFollowChars : cfg.minChars.followup)
    : (cfg.minChars[rule] ?? 40);
  if (output.length < minLen) r.push('answer too short');
  if (output.length > cfg.maxAnswerChars) r.push('answer too long');
  if (/[\uFFFD\u0000]/.test(input + output)) r.push('bad characters');
  if (/\b(?:undefined|NaN)\b|\[object/.test(input)) r.push('placeholder in question');

  if (meta.section && meta.section !== 'unlabeled' && !headingPlausible(meta.section)) r.push('section label is not a heading');

  const d = debrisReason(output);
  if (d) r.push(`debris in answer (${d})`);
  const dq = debrisReason(input.replace(/"[^"]*"/g, ''));
  if (dq) r.push(`debris in question (${dq})`);

  if (symbolRatio(output) > cfg.maxSymbolRatio) r.push('garbled symbols');
  if (rule !== 'quantity') {
    const digits = (output.match(/\d/g) || []).length;
    if (digits / output.length > cfg.maxDigitRatio) r.push('mostly numbers');
  }
  if (isLong && output.length > 400 && repeatedPhrases(output) >= 2) r.push('duplicated text');

  // question/answer consistency, per pair type
  if (rule === 'what') {
    const m = input.match(/^What (?:is|are) (.+)\?$/);
    if (!m || !output.toLowerCase().startsWith(m[1].toLowerCase())) r.push('definition subject not at the start of the answer');
  } else if (rule === 'consequence') {
    if (!/\b(?:As a result|Consequently|Therefore|Thus|Hence)\b/.test(output)) r.push('consequence answer has no consequence');
  } else if (rule === 'why') {
    if (!/\b(?:because|due to)\b/i.test(output)) r.push('why answer gives no reason');
  } else if (rule === 'quantity') {
    if (!/\d/.test(output)) r.push('quantity answer has no number');
    if (/(?<![\w-])\d+(?:\.\d+)?(?![\w-])/.test(input)) r.push('quantity question contains the number');   // "selenium-75" is a name, not a leaked answer
  } else if (rule === 'abbreviation') {
    const m = input.match(/^What does (\S+) stand for\?$/);
    if (!m || !output.startsWith(`${m[1]} stands for `)) r.push('abbreviation mismatch');
  } else if (follow) {
    if (!history.length) {
      r.push('follow-up without history');
    } else if (meta.followup === 'abbr') {
      if (!/^[A-Za-z0-9-]+ stands for /.test(output)) r.push('abbreviation mismatch');
    } else {
      const k = key(output);
      const earlier = history.filter((m) => m.role === 'assistant').map((m) => key(m.content));
      if (earlier.some((x) => x === k || x.includes(k))) r.push('repeats an earlier answer');
      if (meta.followup === 'why' && !/\b(?:because|due to)\b/i.test(output)) r.push('why answer gives no reason');
    }
  } else if (isLong) {
    const why = sectionMismatch(input, output, meta.section, meta.turns > 1);
    if (why) r.push(why);
  }
  return r;
}

// ---------- whole dataset ----------

export function cleanDataset(pairs, cfg) {
  const kept = [];
  const rejected = [];
  const tally = {};
  const byQuestion = new Map();
  const seenAnswers = new Set();
  const broken = new Set();                       // conversations with a rejected turn: later turns cannot stand alone
  const convKey = (p) => JSON.stringify((p.history || []).map((m) => m.content)) + '||' + p.input;

  for (const p of pairs) {
    const tid = p.meta && p.meta.threadId;
    const reasons = tid && broken.has(tid) ? ['earlier turn rejected'] : checkPair(p, cfg);
    const isLong = p.meta && (p.meta.rule === 'section' || p.meta.rule === 'abstract');
    const answerKey = isLong ? `${p.meta.paperId}||${key(p.output)}` : null;

    if (!reasons.length) {
      const prev = byQuestion.get(convKey(p));
      if (prev) reasons.push(prev.output === p.output ? 'duplicate pair' : 'same question, different answer');
      else if (answerKey && seenAnswers.has(answerKey)) reasons.push('duplicate answer');
    }

    if (reasons.length) {
      rejected.push({ pair: p, reasons });
      for (const x of reasons) tally[x] = (tally[x] || 0) + 1;
      if (tid) broken.add(tid);
    } else {
      kept.push(p);
      byQuestion.set(convKey(p), p);
      if (answerKey) seenAnswers.add(answerKey);
    }
  }
  return { pairs: kept, rejected, tally };
}
