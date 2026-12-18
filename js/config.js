export const CONFIG = {
  schemaVersion: 3,

  rules: {
    abstractMaxChars: 2000,   // the abstract answer is clipped to this length (at a sentence end)
    maxSymbolRatio: 0.03,
  },

  // section answers and follow-up conversations
  threads: {
    leadSentences: 2,         // first answer: this many sentences...
    leadMaxChars: 450,        // ...unless that is longer than this
    batchSentences: 3,        // each "tell me more" answer
    batchMaxChars: 700,
    maxTurns: 4,              // at most this many answers per conversation
    tailMaxChars: 300,        // a short tail joins the last answer instead of being lost
    minLeadChars: 120,        // a section is skipped if its first answer is shorter than this
    minFollowChars: 80,       // a follow-up answer shorter than this is merged into one richer answer
  },

  // fact pairs per section (definitions and abbreviations are not capped)
  facts: {
    why: 3,
    quantity: 2,
  },

  quality: {
    minQuestionChars: 15,
    maxQuestionChars: 700,
    maxAnswerChars: 3500,
    maxSymbolRatio: 0.04,
    maxDigitRatio: 0.3,
    // shortest allowed answer, by pair type
    minChars: { abstract: 200, section: 120, followup: 60, abbreviation: 40, what: 60, consequence: 80, why: 40, quantity: 40 },
    minAbbrFollowChars: 15,
  },

  balance: {
    factor: 2,        // one paper may have at most this many times the median pairs per paper...
    minPerPaper: 30,  // ...but never fewer than this
  },

  clean: {
    smallFontRatio: 0.8,
    headingRatio: 1.17,
    titleRatio: 1.5,
    repeatPageFraction: 0.4,
    maxHeaderChars: 100,
    maxHeadingChars: 120,
    minSectionChars: 100,
    tableZoneLines: 20,
    indentMin: 4,
    indentMax: 30,
    // a section is dropped when its heading equals or starts with one of these
    dropSections: [
      'ccs concepts', 'keywords', 'index terms',
      'acknowledg', 'author contributions', 'authors contributions', 'funding', 'data availability',
      'conflict of interest', 'conflicts of interest', 'institutional review board', 'informed consent',
      'declaration', 'supplementary', 'abbreviations', 'ethics', 'publisher', 'disclosure',
      'credit', 'competing', 'author information',
    ],
    stopSections: ['references', 'bibliography'],
  },
};
