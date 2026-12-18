// Phrasing banks for follow-up questions. EDIT THESE: add the ways your real users ask.
// The wording is picked deterministically per conversation, so the same data always gives the same file.

export const BANKS = {
  // "tell me more about what you just said"
  detail: [
    'Can you go into more detail?',
    'Please explain that in more depth.',
    'Could you elaborate on that?',
    'Tell me more.',
    'Can you expand on that?',
    'more in depth',
    'Give me a more detailed explanation.',
    'I need more detail on that.',
    'Can you explain that further?',
    'Please be more thorough.',
  ],
  // "keep going"
  more: [
    'What else does it say?',
    'Please continue.',
    'Is there more to it?',
    'What else should I know about this?',
    'Go on.',
    'Anything else important?',
    'Can you continue?',
  ],
  // "give me the reason" (used when the source states a reason)
  why: [
    'Why is that?',
    'Why does that happen?',
    'Can you explain why?',
    'What is the reason for that?',
  ],
  // {ABBR} is replaced by the abbreviation
  abbr: [
    'What does {ABBR} stand for?',
    'What is {ABBR} short for?',
    'Can you tell me what {ABBR} means?',
  ],
};

export function pick(list, seed) {
  let h = 0;
  for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}
