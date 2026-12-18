// Dataset balance: stop one paper from dominating. Pure functions, no DOM.
//
// A paper above the cap is thinned so that breadth and depth shrink together:
//   priority of a turn = (its conversation's position within its section) + (its turn number - 1)
// so every section's opening answer survives first, then second conversations and first follow-ups, and the
// deepest "tell me more" turns are trimmed last. A turn always has a smaller priority number than the turn after
// it, so a follow-up can never be kept without the turns before it.

// Which conversation type comes first inside a section: broad answer, then sharp facts
const RANK = { abstract: 0, section: 1, abbreviation: 2, consequence: 3, why: 3, what: 4, quantity: 5 };

function median(nums) {
  const a = [...nums].sort((x, y) => x - y);
  const n = a.length;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}

// cfg = { factor, minPerPaper }: cap = max(minPerPaper, factor x median pairs per paper)
export function balancePairs(pairs, cfg) {
  const byPaper = new Map();
  for (const p of pairs) {
    if (!byPaper.has(p.meta.paperId)) byPaper.set(p.meta.paperId, []);
    byPaper.get(p.meta.paperId).push(p);
  }
  if (byPaper.size < 2) return { pairs, trimmed: [], cap: null, median: null, perPaper: [] };

  const med = median([...byPaper.values()].map((a) => a.length));
  const cap = Math.max(cfg.minPerPaper, Math.ceil(cfg.factor * med));

  const keep = new Set();
  const perPaper = [];

  for (const [paperId, list] of byPaper) {
    if (list.length <= cap) {
      list.forEach((p) => keep.add(p));
      continue;
    }

    // conversations (a single pair is a conversation of one turn), grouped by section
    const convs = new Map();
    list.forEach((p, i) => {
      const k = p.meta.threadId || `single:${i}`;
      if (!convs.has(k)) convs.set(k, []);
      convs.get(k).push(p);
    });
    const sections = new Map();
    for (const c of convs.values()) {
      const k = c[0].meta.sectionIndex ?? c[0].meta.section;
      if (!sections.has(k)) sections.set(k, []);
      sections.get(k).push(c);
    }

    // every turn becomes an "atom" with a priority number
    const byPriority = new Map();
    for (const q of sections.values()) {
      [...q]
        .sort((a, b) => (RANK[a[0].meta.rule] ?? 9) - (RANK[b[0].meta.rule] ?? 9))
        .forEach((conv, r) => {
          conv.forEach((p, t) => {
            const d = r + t;
            if (!byPriority.has(d)) byPriority.set(d, []);
            byPriority.get(d).push(p);
          });
        });
    }

    // take whole priority levels until the cap; spread the last, partial level evenly
    let total = 0;
    for (const d of [...byPriority.keys()].sort((a, b) => a - b)) {
      const group = byPriority.get(d);
      const room = cap - total;
      if (room <= 0) break;
      if (group.length <= room) {
        group.forEach((p) => keep.add(p));
        total += group.length;
      } else {
        for (let i = 0; i < room; i++) keep.add(group[Math.floor((i * group.length) / room)]);
        total += room;
        break;
      }
    }
    perPaper.push({ paperId, before: list.length, after: total });
  }

  return {
    pairs: pairs.filter((p) => keep.has(p)),
    trimmed: pairs.filter((p) => !keep.has(p)),
    cap,
    median: med,
    perPaper,
  };
}
