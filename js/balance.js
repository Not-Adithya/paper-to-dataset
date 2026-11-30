// Dataset balance: stop one paper from dominating. Pure functions, no DOM.
// A paper above the cap is thinned section by section: every section keeps its best pair first,
// then second-best pairs are added round by round until the cap is reached, so nothing is cut wholesale.

// Which pair types survive trimming first: sharp, reliable ones before fill-in-the-blank numbers
const RANK = { abstract: 0, section: 1, abbreviation: 2, reason: 3, definition: 4, number: 5 };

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

    const sections = new Map();
    for (const p of list) {
      const k = p.meta.sectionIndex ?? p.meta.section;
      if (!sections.has(k)) sections.set(k, []);
      sections.get(k).push(p);
    }
    const queues = [...sections.values()].map((q) =>
      [...q].sort((a, b) => (RANK[a.meta.rule] ?? 9) - (RANK[b.meta.rule] ?? 9))
    );

    const chosen = [];
    for (let round = 0; chosen.length < cap; round++) {
      const avail = queues.filter((q) => q.length > round).map((q) => q[round]);
      if (!avail.length) break;
      const need = cap - chosen.length;
      if (avail.length <= need) {
        chosen.push(...avail);
      } else {
        for (let i = 0; i < need; i++) chosen.push(avail[Math.floor((i * avail.length) / need)]);   // spread evenly
      }
    }
    chosen.forEach((p) => keep.add(p));
    perPaper.push({ paperId, before: list.length, after: chosen.length });
  }

  return {
    pairs: pairs.filter((p) => keep.has(p)),
    trimmed: pairs.filter((p) => !keep.has(p)),
    cap,
    median: med,
    perPaper,
  };
}
