// Turns final pairs into downloadable text. Pure functions, no DOM.
// Formats:
//   io     { input, output }                       follow-ups carry the earlier conversation inside `input`
//   alpaca { instruction, input, output }          instruction = the question, input = earlier conversation (or "")
//   chat   { messages: [{ role, content }, ... ] } one record per conversation, all turns together

export const FORMATS = {
  io: 'Input / Output',
  alpaca: 'Alpaca (instruction / input / output)',
  chat: 'Chat messages (multi-turn)',
};

const transcript = (history) =>
  history.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n');

export function buildRecords(pairs, includeMeta, format = 'io') {
  if (format === 'chat') {
    const recs = [];
    const byThread = new Map();
    for (const p of pairs) {
      const tid = p.meta && p.meta.threadId;
      let rec = tid ? byThread.get(tid) : null;
      if (!rec) {
        rec = { messages: [] };
        if (includeMeta) rec.meta = { ...p.meta };
        recs.push(rec);
        if (tid) byThread.set(tid, rec);
      }
      rec.messages.push({ role: 'user', content: p.input }, { role: 'assistant', content: p.output });
      if (includeMeta && rec.meta) rec.meta.turns = rec.messages.length / 2;
    }
    return recs;
  }

  return pairs.map((p) => {
    const hist = p.history && p.history.length ? p.history : null;
    let rec;
    if (format === 'alpaca') {
      rec = { instruction: p.input, input: hist ? transcript(hist) : '', output: p.output };
    } else {
      rec = { input: hist ? `${transcript(hist)}\nUser: ${p.input}` : p.input, output: p.output };
    }
    if (includeMeta) rec.meta = p.meta;
    return rec;
  });
}

export function toJson(pairs, includeMeta, format = 'io') {
  return JSON.stringify(buildRecords(pairs, includeMeta, format), null, 2);
}

export function toJsonl(pairs, includeMeta, format = 'io') {
  return buildRecords(pairs, includeMeta, format).map((r) => JSON.stringify(r)).join('\n') + '\n';
}
