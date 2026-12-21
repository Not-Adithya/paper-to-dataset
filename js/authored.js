// Loader for hand-written examples (the authored file). Pure functions, no DOM.
//
// File format - one block per example:
//   ### type: comparative | topic: TOFD vs pulse-echo | source: "Book or paper", section | status: reviewed | holdout: yes
//   ("holdout: yes" is optional: it keeps that example out of training so you can test on it)
//   Q: the question
//   A:
//   the answer (any number of lines, Markdown allowed)
//
// Only status: reviewed is used. Everything else is counted and reported, never silently dropped.

export const RESPONSE_TYPES = [
  'direct', 'explanatory', 'sequential', 'enumerative', 'comparative',
  'detailed', 'simplified', 'analytical', 'conditional', 'limitations', 'declining',
];

const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function parseAuthored(rawText) {
  const text = String(rawText).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/^### /m).slice(1);
  const examples = [];
  const errors = [];
  let drafts = 0;
  const seen = new Set();

  blocks.forEach((block, i) => {
    const n = i + 1;
    const nl = block.indexOf('\n');
    const head = nl === -1 ? block : block.slice(0, nl);
    const body = nl === -1 ? '' : block.slice(nl + 1);

    const meta = {};
    for (const part of head.split(/\s\|\s/)) {
      const m = part.match(/^\s*([a-z]+)\s*:\s*(.+?)\s*$/i);
      if (m) meta[m[1].toLowerCase()] = m[2];
    }
    const label = `example ${n}${meta.topic ? ` (${meta.topic.slice(0, 40)})` : ''}`;

    if (!meta.type || !meta.status) { errors.push(`${label}: header needs "type" and "status"`); return; }
    if (!RESPONSE_TYPES.includes(meta.type.toLowerCase())) { errors.push(`${label}: unknown type "${meta.type}"`); return; }
    if (meta.status.toLowerCase() !== 'reviewed') { drafts++; return; }
    if (!meta.source) { errors.push(`${label}: no source`); return; }

    const m = body.match(/^Q:\s*([\s\S]+?)\nA:[ \t]*\n?([\s\S]*)$/);
    if (!m) { errors.push(`${label}: could not find "Q:" followed by "A:"`); return; }
    const question = m[1].trim();
    const answer = m[2].trim();
    if (question.length < 10) { errors.push(`${label}: question is too short`); return; }
    if (answer.length < 20) { errors.push(`${label}: answer is too short`); return; }
    if (seen.has(norm(question))) { errors.push(`${label}: same question as an earlier example`); return; }
    seen.add(norm(question));

    examples.push({
      type: meta.type.toLowerCase(),
      topic: meta.topic || '',
      source: meta.source,
      holdout: /^(?:yes|true|1)$/i.test(meta.holdout || ''),
      question,
      answer,
    });
  });

  return { examples, errors, drafts };
}

function hash(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

// Which examples are kept out of training so the model can be tested on them.
//   1. If any example says "holdout: yes" in its header, exactly those are held out (you choose; editing a question
//      later cannot move an example between training and testing).
//   2. Otherwise `perType` examples of each type are picked automatically. A type with one example is never held out.
export function selectHeldOut(examples, perType = 1) {
  const marked = examples.some((e) => e.holdout);
  if (marked) {
    return { train: examples.filter((e) => !e.holdout), held: examples.filter((e) => e.holdout), mode: 'marked' };
  }
  const byType = new Map();
  examples.forEach((e, i) => {
    if (!byType.has(e.type)) byType.set(e.type, []);
    byType.get(e.type).push(i);
  });
  const held = new Set();
  for (const idxs of byType.values()) {
    if (idxs.length < 2) continue;
    [...idxs].sort((a, b) => hash(examples[a].question) - hash(examples[b].question)).slice(0, perType).forEach((i) => held.add(i));
  }
  return {
    train: examples.filter((_, i) => !held.has(i)),
    held: examples.filter((_, i) => held.has(i)),
    mode: 'automatic',
  };
}

// examples -> pairs in the same shape the rest of the pipeline uses.
// `copies` repeats each example (its own share of the training data); every copy is its own conversation.
export function authoredPairs(examples, copies, schemaVersion, tag = 'train') {
  const out = [];
  for (let c = 0; c < copies; c++) {
    examples.forEach((e, i) => {
      out.push({
        input: e.question,
        output: e.answer,
        history: [],
        meta: {
          stage: 1,
          rule: 'authored',
          source: 'authored',
          response_type: e.type,
          topic: e.topic,
          citation: e.source,
          section: e.topic || 'authored',
          sectionIndex: i,
          paperId: 'authored',
          threadId: `authored#${tag}.${i}.c${c}`,
          turn: 1,
          turns: 1,
          schemaVersion,
        },
      });
    });
  }
  return out;
}
