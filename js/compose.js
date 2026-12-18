// Rule-based answer composition. No AI. Pure functions, no DOM.
// Builds structured, multi-sentence answers and follow-up turns out of the paper's own sentences:
//   section  - a short lead answer, then "more detail" turns that continue through the section
//   what     - "What is X?": the defining sentence plus the sentences that keep talking about X
//   consequence / why / quantity / abbreviation - the same idea for other kinds of facts
// A conversation is { rule, question, turns: [{ a }, { q, kind, a }, ...] }; turn 1 has no q (it is the question).

import { splitSentences, lowerFirst, REFERS_ELSEWHERE, DEPENDENT_START, CORRUPT, BAD_SUBJECT } from './sentences.js';
import { debrisReason, symbolRatio } from './quality.js';
import { BANKS, pick } from './banks.js';

const PRON = /^(?:This|These|Those|That|It|They|Such)\b/;
const LINK = /^(?:As a result|Consequently|Therefore|Thus|Hence|Additionally|Also|Furthermore|Moreover|In addition|For example|For instance)\b/;
const RESULT_LINK = /^(?:As a result|Consequently|Therefore|Thus|Hence)\b/;
const STOPW = new Set(['of', 'the', 'and', 'for', 'in', 'on', 'to', 'a', 'an', 'with', 'by']);
const TITLE_SMALL = new Set(['of', 'the', 'and', 'for', 'in', 'on', 'to', 'a', 'an', 'with', 'by', 'versus', 'vs', 'using', 'from', 'at', 'or']);

// ---------- text preparation ----------

// A paper title that got glued to the front of a section ("Phased Array Ultrasound ... Pipe Joints Phased array ...")
export function stripGluedTitle(text) {
  const words = text.split(/\s+/);
  const first = words[0] && words[0].toLowerCase();
  if (!first || words.length < 12) return text;
  for (let k = 4; k <= 16 && k < words.length; k++) {
    if (words[k].toLowerCase() !== first) continue;
    const span = words.slice(0, k);
    const titleish =
      span.every((w) => /^[A-Z0-9(]/.test(w) || TITLE_SMALL.has(w.toLowerCase()) || /^[a-z]+-[a-z]+$/.test(w)) &&
      !span.some((w) => /[.!?;:,]$/.test(w));
    if (titleish) return text.replace(new RegExp(`^(?:\\S+\\s+){${k}}`), '');
  }
  return text;
}

// text -> [{ s, para }]
export function toSentences(text) {
  const out = [];
  text.split(/\n\n+/).forEach((p, para) => {
    for (const raw of splitSentences(p.trim())) {
      const s = raw.trim();
      if (s) out.push({ s, para });
    }
  });
  return out;
}

export const joinS = (arr) =>
  arr.map((x, i) => (i === 0 ? '' : x.para !== arr[i - 1].para ? '\n\n' : ' ') + x.s).join('');

// A sentence that is safe to put into an answer
const ok = (s) =>
  s.length >= 25 && s.split(' ').length >= 5 &&
  /[.!?]["”’)]?$/.test(s) &&
  !CORRUPT.test(s) && !REFERS_ELSEWHERE.test(s) && !debrisReason(s) && symbolRatio(s) <= 0.03;

// indexes of the sentences right after i that keep talking about the same thing
function continuation(sents, i, max, S = null) {
  const out = [];
  for (let j = i + 1; j < sents.length && out.length < max; j++) {
    const s = sents[j].s;
    const cont = PRON.test(s) || LINK.test(s) || (S && s.startsWith(S));
    if (!cont || !ok(s)) break;
    out.push(j);
  }
  return out;
}

// ---------- abbreviations ----------

// "Long Name (ABBR)" where the initials of the long name really spell ABBR
export function abbrInSentence(s) {
  const found = [];
  const re = /\(([A-Za-z][A-Za-z0-9-]{1,11})\)/g;
  let m;
  while ((m = re.exec(s))) {
    const abbr = m[1];
    if ((abbr.match(/[A-Z]/g) || []).length < 2) continue;
    const letters = abbr.replace(/(?<=[A-Z])s$/, '').replace(/[^A-Za-z]/g, '').toLowerCase();
    if (letters.length < 2) continue;

    const before = s.slice(0, m.index).trimEnd();
    const tokens = [...before.matchAll(/[^\s-]+/g)].slice(-(letters.length + 4));
    let long = null;
    for (let k = letters.length; k <= Math.min(tokens.length, letters.length + 3) && !long; k++) {
      const win = tokens.slice(-k);
      if (!/^[A-Za-z]/.test(win[0][0])) continue;
      if (STOPW.has(win[0][0].toLowerCase())) continue;
      if (win.slice(0, -1).some((w) => /[.!?;:]$/.test(w[0]))) continue;
      const initials = win.map((w) => w[0]).filter((w) => !STOPW.has(w.toLowerCase())).map((w) => w[0].toLowerCase()).join('');
      if (initials === letters) long = before.slice(win[0].index).trim();
    }
    if (long) found.push({ abbr, letters, long });
  }
  return found;
}

// ---------- splitting a list of sentences into a lead answer and the rest ----------

function leadAndRest(list) {
  const lead = list.length >= 3 ? list.slice(0, 2) : list.slice(0, 1);
  return { lead, rest: list.slice(lead.length) };
}

// ---------- section conversation: lead answer, then batches ----------

export function sectionConversation(sents, T, seed, threads) {
  if (!sents.length) return null;
  let i = 0;
  const take = (maxSent, maxChars, minChars) => {
    const got = [];
    let len = 0;
    while (i < sents.length && got.length < maxSent) {
      const s = sents[i];
      if (got.length && len + s.s.length > maxChars) break;
      got.push(s);
      len += s.s.length + 1;
      i++;
      if (i < sents.length && sents[i].para !== s.para && len >= minChars) break;   // stop at a paragraph break once long enough
    }
    return got;
  };

  const lead = take(T.leadSentences, T.leadMaxChars, 100);
  while (lead.length && joinS(lead).length < 100 && i < sents.length) lead.push(sents[i++]);
  if (!lead.length) return null;

  if (!threads) {
    // single answer: lead plus the first batch, never cut mid-sentence
    const more = take(T.batchSentences, T.batchMaxChars, 200);
    return { turns: [{ a: joinS([...lead, ...more]) }] };
  }

  const groups = [lead];
  while (i < sents.length && groups.length < T.maxTurns) {
    const b = take(T.batchSentences, T.batchMaxChars, 200);
    if (!b.length) break;
    groups.push(b);
  }
  if (i < sents.length && groups.length > 1) {                // a short tail joins the last batch instead of being lost
    const tail = sents.slice(i);
    const last = groups[groups.length - 1];
    if (joinS(tail).length <= T.tailMaxChars && joinS(last).length + joinS(tail).length <= T.batchMaxChars * 1.5) last.push(...tail);
  }

  const turns = groups.map((g, k) => ({ a: joinS(g) }));
  let n = 0;
  for (let k = 1; k < turns.length; k++) {
    turns[k].kind = k === 1 ? 'detail' : 'more';
    turns[k].q = pick(BANKS[turns[k].kind], `${seed}|${k}`);
    n++;
  }

  // if the lead answer defines an abbreviation, ask about it right after the lead
  if (turns.length < T.maxTurns) {
    const ab = abbrInSentence(joinS(lead)).find(Boolean);
    if (ab) {
      turns.splice(1, 0, {
        kind: 'abbr',
        q: pick(BANKS.abbr, `${seed}|abbr`).replace('{ABBR}', ab.abbr),
        a: `${ab.abbr} stands for ${ab.long}.`,
      });
      const firstFollow = turns.findIndex((t, k) => k > 1 && t.kind);
      if (firstFollow > 0) {                                  // re-label so the first elaboration is still "detail"
        turns[firstFollow].kind = 'detail';
        turns[firstFollow].q = pick(BANKS.detail, `${seed}|d`);
      }
    }
  }
  return { turns };
}

// ---------- fact units ----------

const POSS_COPULA = /^(?:a|an|the|one of|defined as|known as|called|used)\b/i;
const SUBJ_BLOCK = /\b(?:and|or|which|that|who|where|when|how|why|what|if|since|because|while|although|not|to|from|for|by|with|at|than|about|between|among)\b/i;
const PWHY = /^(These|Those|This|They|It)\s+(?:\w+\s+)?(is|are|was|were)\s+(.+?),?\s+(?:due to|because of|because)\s+(.+)$/;

// "What is X?" from a defining sentence, answered with the sentences that continue about X
function whatUnits(sents, T, seed, threads, used) {
  const out = [];
  for (let i = 0; i < sents.length; i++) {
    if (used.has(i)) continue;
    const a = sents[i].s;
    if (!ok(a)) continue;
    const m = a.match(/^((?:[A-Z][\w-]*)(?:\s[\w()\/-]+){0,4}?)\s+(is|are|include|includes|refers to|involves|means)\b\s*(.*)$/);
    if (!m) continue;
    const S = m[1];
    if (BAD_SUBJECT.test(S) || SUBJ_BLOCK.test(S) || S.split(' ').length > 6 || /\b(?:paper|work|study|section|goal|aim|purpose)\b/i.test(S)) continue;
    if (/^(?:is|are)$/.test(m[2]) && !POSS_COPULA.test(m[3])) continue;                 // "X is crucial" is not a definition

    const extra = continuation(sents, i, 3, S);
    if (!extra.length) continue;                                                        // one bare sentence is exactly what we avoid
    const list = [sents[i], ...extra.map((j) => sents[j])];
    [i, ...extra].forEach((j) => used.add(j));

    const plural = /^(?:are|include)$/.test(m[2]);
    const question = `What ${plural ? 'are' : 'is'} ${lowerFirst(S)}?`;
    const sd = `${seed}|what${i}`;

    if (!threads) {
      out.push({ rule: 'what', question, turns: [{ a: joinS(list) }] });
      continue;
    }

    const { lead, rest } = leadAndRest(list);
    if (!rest.length || joinS(rest).length < T.minFollowChars) {      // a follow-up that would be one thin sentence: keep one richer answer
      out.push({ rule: 'what', question, turns: [{ a: joinS(list) }] });
      continue;
    }
    const turns = [{ a: joinS(lead) }];
    if (rest.length) {
      // if a following sentence states a reason with a pronoun subject, ask "Why are they ...?"
      const k = rest.findIndex((x) => {
        const w = x.s.match(PWHY);
        return w && w[3].split(' ').length <= 6 && !/\bthat\b/.test(w[3]);
      });
      let q = null;
      let kind = 'detail';
      if (k >= 0) {
        const w = rest[k].s.match(PWHY);
        const pron = /^(?:These|Those|They)$/.test(w[1]) ? 'they' : 'it';
        q = `Why ${w[2]} ${pron} ${w[3]}?`;
        kind = 'why';
      } else {
        q = pick(BANKS.detail, sd);
      }
      turns.push({ q, kind, a: joinS(rest) });
    }
    out.push({ rule: 'what', question, turns });
  }
  return out;
}

// "Due to X, Y. As a result, Z."  ->  "What was the consequence of X?"
function consequenceUnits(sents, used) {
  const out = [];
  for (let i = 0; i + 1 < sents.length; i++) {
    if (used.has(i) || used.has(i + 1)) continue;
    const m = sents[i].s.match(/^(?:Due to|Because of)\s+(.+?),\s+(.+)$/);
    if (!m || m[1].length > 90 || !RESULT_LINK.test(sents[i + 1].s) || !ok(sents[i].s) || !ok(sents[i + 1].s)) continue;
    const picked = [sents[i], sents[i + 1]];
    if (sents[i + 2] && /^(?:This|These)\b/.test(sents[i + 2].s) && ok(sents[i + 2].s)) picked.push(sents[i + 2]);
    picked.forEach((x) => used.add(sents.indexOf(x)));
    out.push({ rule: 'consequence', question: `What was the consequence of ${lowerFirst(m[1])}?`, turns: [{ a: joinS(picked) }] });
  }
  return out;
}

// "X happened because Y."  ->  "Why does the paper state that X happened?"
function whyUnits(sents, used, max) {
  const out = [];
  for (let i = 0; i < sents.length && out.length < max; i++) {
    if (used.has(i)) continue;
    const s = sents[i].s;
    if (!ok(s) || DEPENDENT_START.test(s)) continue;
    const m = s.match(/^(.+?),?\s+(?:because|due to)\s+(.+)$/);
    if (!m) continue;
    const main = m[1].replace(/[,;:\s]+$/, '');
    if (main.split(' ').length < 5 || main.length > 180 || /[()]/.test(main) || BAD_SUBJECT.test(main.split(' ')[0] + ' ')) continue;
    const ex = continuation(sents, i, 1);
    const list = [sents[i], ...ex.map((j) => sents[j])];
    [i, ...ex].forEach((j) => used.add(j));
    out.push({ rule: 'why', question: `Why does the paper state that ${lowerFirst(main)}?`, turns: [{ a: joinS(list) }] });
  }
  return out;
}

// a sentence with a measured value -> "What is <the thing measured>?"
const VERB_LEMMA = { achieved: 'achieve', reached: 'reach', measured: 'measure', obtained: 'obtain', yielded: 'yield', required: 'require', showed: 'show', recorded: 'record', reported: 'report', produced: 'produce', calculated: 'calculate', estimated: 'estimate' };
const UNITS = 'mm|cm|km|MHz|GHz|kHz|Hz|dB|rem|mrem|Ci|kV|mA|mg|kg|psi|MPa|GPa|ms|°C|°F|μm|µm|nm|μs|µs|ns|secs?|seconds?|minutes?|hours?|hrs?|days?|weeks?|months?|years?|epochs?|welds|inspections|inspectors|technicians|joints|specimens|pipes|modules|samples|participants|subjects';
const HAS_QUANTITY = new RegExp(`(?<![\\w.-])(?:\\$\\d|\\d+(?:,\\d{3})*(?:\\.\\d+)?(?:\\s?%|\\s?(?:${UNITS})(?![A-Za-z])))`, 'i');
const COPULA_NUM = /^((?:The|A|An)\s+[^,;()]{3,80}?)\s+(is|are|was|were)\s+(?:approximately|about|around|roughly|estimated (?:at|to be)|equal to|set (?:at|to)|typically|only|nearly|at least|at most)?\s*\$?\d/;
const VERB_NUM = new RegExp(`^((?:The|A|An)\\s+[^,;()]{3,80}?)\\s+(${Object.keys(VERB_LEMMA).join('|')})\\b(.{0,120}?)\\$?\\d`);

function quantityUnits(sents, used, max) {
  const out = [];
  for (let i = 0; i < sents.length && out.length < max; i++) {
    if (used.has(i)) continue;
    const s = sents[i].s;
    if (!ok(s) || DEPENDENT_START.test(s) || s.length > 260 || /[=×≥≤<>;]/.test(s)) continue;
    if ((s.match(/\d+(?:\.\d+)?/g) || []).length > 4 || !HAS_QUANTITY.test(s)) continue;

    let q = null;
    let m = s.match(COPULA_NUM);
    if (m && m[1].split(' ').length <= 9 && !BAD_SUBJECT.test(m[1])) q = `What ${m[2]} ${lowerFirst(m[1])}?`;
    if (!q && (m = s.match(VERB_NUM)) && m[1].split(' ').length <= 9 && !BAD_SUBJECT.test(m[1])) q = `What did ${lowerFirst(m[1])} ${VERB_LEMMA[m[2]]}?`;
    if (!q) continue;

    const ex = continuation(sents, i, 1);
    const list = [sents[i], ...ex.map((j) => sents[j])];
    [i, ...ex].forEach((j) => used.add(j));
    out.push({ rule: 'quantity', question: q, turns: [{ a: joinS(list) }] });
  }
  return out;
}

// "Long Name (ABBR)" -> "What does ABBR stand for?", answered with the defining sentence and what follows
function abbreviationUnits(sents, seenAbbr) {
  const out = [];
  sents.forEach((x, i) => {
    if (!ok(x.s) || x.s.length > 600) return;
    for (const ab of abbrInSentence(x.s)) {
      if (seenAbbr.has(ab.letters)) continue;
      seenAbbr.add(ab.letters);
      const ex = continuation(sents, i, 1);
      out.push({
        rule: 'abbreviation',
        abbr: ab.abbr,
        question: `What does ${ab.abbr} stand for?`,
        turns: [{ a: `${ab.abbr} stands for ${ab.long}. ${joinS([x, ...ex.map((j) => sents[j])])}` }],
      });
    }
  });
  return out;
}

// ---------- everything for one section ----------
// opts: { T, seed, threads, seenAbbr, caps: { why, quantity } }
export function composeFacts(sents, opts) {
  const { T, seed, threads, seenAbbr, caps } = opts;
  const used = new Set();
  const convs = [];
  convs.push(...whatUnits(sents, T, seed, threads, used));
  convs.push(...consequenceUnits(sents, used));
  convs.push(...whyUnits(sents, used, caps.why));
  convs.push(...quantityUnits(sents, used, caps.quantity));
  convs.push(...abbreviationUnits(sents, seenAbbr));
  return convs;
}
