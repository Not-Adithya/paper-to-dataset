// Rule-based data: cleaned paper -> pairs { input, output, history, meta }.
// No AI. Every answer is built from the paper's own sentences. Pure functions, no DOM.
//
// A conversation is stored as one pair per turn. Turn 1 has no history; each follow-up carries the earlier turns in
// `history` ([{ role, content }, ...]), and all turns share meta.threadId.

import { repairAnswer, symbolRatio } from './quality.js';
import { stripCitations } from './sentences.js';
import { headingPlausible } from './clean.js';
import { toSentences, composeFacts, sectionConversation, stripGluedTitle } from './compose.js';

// Heading -> section type (first match wins)
const TYPES = [
  ['abstract', /^abstract\b/i],
  ['contributions', /^(?:(?:key|main|major|our)\s+)?contributions?\b/i],   // NOT "Author Contributions"
  ['introduction', /^introduction$/i],
  ['dataset', /\b(?:dataset|data set|corpus)\b/i],
  ['related', /related work|background|prior work|literature/i],
  ['results', /\bresults?\b|\bevaluation\b|\bexperiments?\b/i],
  ['discussion', /discussion|conclusion|future work|limitations/i],
  ['method', /method|architecture|framework/i],
];

// How an answer is shaped, so the dataset's variety can be counted. Rule-based answers are plain prose or one line.
const RESPONSE_TYPE = { abstract: 'explanatory', section: 'explanatory', what: 'explanatory', consequence: 'explanatory', why: 'explanatory', quantity: 'direct', abbreviation: 'direct' };

// Sections that never belong in technical answers
const SKIP_SECTION = /^(?:author contributions?|authors.? contributions?|funding|data availability|conflicts? of interest|institutional review|informed consent|acknowledg|supplementary|abbreviations|declarations?|ethics|publisher|disclosure|credit|competing|author information|references|bibliography)/i;

const GENERIC = new Set([
  'introduction', 'related work', 'background', 'methodology', 'methods', 'method',
  'results', 'discussion', 'discussions', 'conclusion', 'conclusions', 'dataset',
]);

const stripNumber = (h) => h.replace(/^\d+(?:\.\d+)*\.?\s*/, '').trim();

function prettyHeading(h) {
  const t = stripNumber(h);
  return t === t.toUpperCase() ? t.toLowerCase() : t;
}

// Front-matter junk: title page, committee, copyright, table-of-contents tails
const FRONT_MATTER = /all rights reserved|©\s*copyright|committee member|in partial fulfillment of the requirements/i;
const CUT_AT = /\s+(?:[ivxlc]{1,6}\s+)?(?:table of contents|list of (?:figures|tables|abbreviations|symbols))\b[\s\S]*$/i;

function tidySection(s) {
  const text = s.text.replace(CUT_AT, '').trim();
  if (FRONT_MATTER.test(text) || text.length < 100) return null;
  return { ...s, text };
}

// A heading is safe to show inside a question only if it reads like a real heading
const headingUsable = (h) =>
  /^[A-Za-z][A-Za-z0-9 ,&:'()\/.-]{2,90}$/.test(stripNumber(h)) && !/=|\bsection no\b/i.test(h) && headingPlausible(h);

function classify(heading) {
  const t = stripNumber(heading);
  for (const [type, re] of TYPES) if (re.test(t)) return type;
  return null;
}

function question(type, title, topic, generic) {
  switch (type) {
    case 'contributions':
      return `What are the key contributions of the paper "${title}"?`;
    case 'introduction':
      return `What problem does the paper "${title}" address, and what motivates its approach?`;
    case 'related':
      if (/^background$/i.test(topic)) return `What background does the paper "${title}" give?`;
      return generic
        ? `What related work does the paper "${title}" review?`
        : `What prior work on ${topic} does the paper "${title}" review?`;
    case 'dataset':
      return `Describe the dataset used in the paper "${title}".`;
    case 'method':
      return generic
        ? `Describe the methodology of the paper "${title}".`
        : `Describe the methodology used in the paper "${title}" for ${topic}.`;
    case 'results':
      return generic
        ? `What results does the paper "${title}" report?`
        : `What results does the paper "${title}" report for ${topic}?`;
    case 'discussion':
      return `What conclusions, limitations and future work does the paper "${title}" discuss?`;
    default:
      return `What does the paper "${title}" say about ${topic}?`;
  }
}

// First words of the answer, used to point at one specific passage
function makeHook(text) {
  const h = text.replace(/["“”]/g, "'").split(/\s+/).slice(0, 12).join(' ').replace(/[,;:.\s]+$/, '');
  return h.length > 90 ? h.slice(0, 90).replace(/\s+\S*$/, '') : h;
}

// Build a question that is specific to this section and guaranteed not to be used already.
// Tries, in order: the parent heading, the opening words of the passage, the heading number, a counter.
function sectionQuestion({ type, title, heading, label, usable, generic, ancestor, answer, seen }) {
  const hook = makeHook(answer);
  const topic = label.replace(/^(?:results?|discussions?|evaluation)\s+(?:from|of|on|for)\s+/i, '');
  const base = usable
    ? question(type, title, topic, generic)
    : `In the paper "${title}", what is discussed in the passage that begins "${hook}…"?`;
  if (!seen.has(base)) return base;

  const extend = (text, add) => `${text.slice(0, -1)}${add}${text.slice(-1)}`;
  const num = (heading.match(/^\d+(?:\.\d+)*/) || [])[0];
  const attempts = [];
  if (ancestor && ancestor !== label) attempts.push((q) => extend(q, ` in the part titled "${ancestor}"`));
  attempts.push((q) => extend(q, `, specifically the section that begins "${hook}…"`));
  if (num) attempts.push((q) => extend(q, ` (section ${num})`));

  let q = base;
  for (const a of attempts) {
    q = a(q);
    if (!seen.has(q)) return q;
  }
  for (let n = 2; ; n++) {                      // last resort, always terminates
    const c = extend(base, ` (occurrence ${n})`);
    if (!seen.has(c)) return c;
  }
}

// Clip text to at most `max` characters, ending on a sentence boundary.
export function clipText(text, max) {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const cutAt = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
  return cutAt >= max * 0.4 ? slice.slice(0, cutAt + 1) : slice.replace(/\s+\S*$/, '');
}

// ---------- main ----------
// opts: { abstract, sections, facts, threads }  (all default true)
export function generateRulePairs(cleaned, cfg, opts = {}) {
  const o = { abstract: true, sections: true, facts: true, threads: true, ...opts };
  const title = cleaned.title || cleaned.paperId.replace(/_+/g, ' ');
  const pairs = [];
  const skipped = [];
  const seenAbbr = new Set();
  const seenInputs = new Set();
  const stack = [];
  let repaired = 0;
  let index = 0;
  let threadN = 0;

  // one conversation -> one pair per turn, each turn carrying the earlier ones as history
  const pushConv = (conv, sectionName) => {
    const threadId = `${cleaned.paperId}#${index}.${++threadN}`;
    const history = [];
    conv.turns.forEach((t, k) => {
      const input = k === 0 ? conv.question : t.q;
      const meta = {
        stage: 1,
        rule: k === 0 ? conv.rule : 'followup',
        section: sectionName,
        sectionIndex: index,
        threadId,
        turn: k + 1,
        turns: conv.turns.length,
        paperId: cleaned.paperId,
        schemaVersion: cfg.schemaVersion,
      };
      if (k > 0) meta.followup = t.kind;
      meta.response_type = k === 0 ? (RESPONSE_TYPE[conv.rule] || 'explanatory') : (t.kind === 'abbr' ? 'direct' : 'explanatory');
      pairs.push({ input, output: t.a, history: history.slice(), meta });
      history.push({ role: 'user', content: input }, { role: 'assistant', content: t.a });
    });
    seenInputs.add(conv.question);
  };

  for (const raw of cleaned.sections) {
    index++;
    if (SKIP_SECTION.test(stripNumber(raw.title))) { skipped.push(`${raw.title} (not technical content)`); continue; }
    const tidy = tidySection(raw);
    if (!tidy) { skipped.push(`${raw.title} (front matter)`); continue; }

    // clean first: glued title, citations, debris, repeated text, cut-off fragments
    const fixed = repairAnswer(stripCitations(stripGluedTitle(tidy.text)));
    if (fixed.changed) repaired++;
    const s = { ...tidy, text: fixed.text };
    if (s.text.length < 100) { skipped.push(`${raw.title} (nothing left after cleanup)`); continue; }

    const usable = headingUsable(s.title);
    const label = usable ? prettyHeading(s.title) : '';
    const sectionName = usable ? s.title.slice(0, 100) : 'unlabeled';

    while (stack.length && stack[stack.length - 1].level >= s.level) stack.pop();
    const own = classify(s.title);
    const parentType = stack.length ? stack[stack.length - 1].type : 'default';
    const type = own || parentType;
    const ancestor = [...stack].reverse().find((a) => a.label)?.label || '';
    stack.push({ level: s.level, type, label });

    const sents = toSentences(s.text);
    const seed = `${cleaned.paperId}|${index}`;

    if (own === 'abstract') {
      const q = `Summarize the paper "${title}".`;
      if (o.abstract && !seenInputs.has(q)) pushConv({ rule: 'abstract', question: q, turns: [{ a: clipText(s.text, cfg.rules.abstractMaxChars) }] }, sectionName);
    } else if (o.sections) {
      const conv = sectionConversation(sents, cfg.threads, seed, o.threads);
      const first = conv && conv.turns[0].a;
      if (!conv || first.length < cfg.threads.minLeadChars) {
        skipped.push(s.title);
      } else if (symbolRatio(first) > cfg.rules.maxSymbolRatio) {
        skipped.push(`${s.title} (equations or garbled text)`);
      } else {
        const generic = GENERIC.has(stripNumber(s.title).toLowerCase());
        const q = sectionQuestion({ type, title, heading: s.title, label, usable, generic, ancestor, answer: first, seen: seenInputs });
        pushConv({ rule: 'section', question: q, turns: conv.turns }, sectionName);
      }
    }

    if (o.facts) {
      // fact questions are asked the way a person would ask them, without the paper title
      const facts = composeFacts(sents, { T: cfg.threads, seed, threads: o.threads, seenAbbr, caps: cfg.facts });
      for (const c of facts) {
        if (seenInputs.has(c.question)) continue;
        pushConv(c, sectionName);
      }
    }
  }

  const byRule = {};
  for (const p of pairs) byRule[p.meta.rule] = (byRule[p.meta.rule] || 0) + 1;
  return { pairs, skipped, stats: { total: pairs.length, byRule, repaired } };
}
