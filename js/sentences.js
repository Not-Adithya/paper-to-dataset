// Text helpers shared by the rule modules. Pure functions, no DOM.

// A full stop after one of these does not end a sentence
const ABBREV = /(?:[Ee]t\.al|[Ee]t al|e\.g|i\.e|etc|vs|Figs?|Eqs?|Sec|Tab|cf|approx|U\.S|U\.K|U\.N|Dr|Mr|Mrs|Ms|Prof|Inc|Ltd|Jr|Sr|Refs?|Vol|pp)\.$/;
const INITIAL = /(?:^|\s)[A-Z]\.$/;

export function splitSentences(paragraph) {
  const parts = paragraph.split(/(?<=[.!?])\s+(?=["“(\[]?[A-Z])/);
  const out = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev !== undefined && (ABBREV.test(prev) || INITIAL.test(prev))) {
      out[out.length - 1] = prev + ' ' + p;
    } else {
      out.push(p);
    }
  }
  return out;
}

// ---------- citations ----------
const CITATION = /\s*\[\d+(?:\s*[,–-]\s*\d+)*\]/g;
const CITATION_AUTHOR_YEAR = /\s*\([A-Z][^()]{0,60}?,\s*(?:19|20)\d{2}[a-z]?(?:\s*[;,][^()]{0,60}?(?:19|20)\d{2}[a-z]?)*\)/g;

export function stripCitations(text) {
  return text
    .replace(CITATION, '')
    .replace(CITATION_AUTHOR_YEAR, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
}

export const lowerFirst = (t) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);

// ---------- shared patterns ----------
export const REFERS_ELSEWHERE = /\b(?:Table|Figure|Fig\.|Section|Sec\.|Eq\.|Equation|Chapter|Appendix)\s*[A-Z]?\d/;
export const DEPENDENT_START = /^(?:This|These|Those|That|It|They|Its|Their|Such|Here|There|However|Thus|Therefore|Hence|Moreover|Furthermore|Additionally|Also|Then|Finally|Second|Secondly|Third|Both|Another|Similarly|Likewise|Overall|Instead|Still|Yet|But|And|So|Next|Further)\b/;
// corrupted text: replacement chars, equation glyph pieces, a word fragment glued to the next sentence ("ex-A good")
export const CORRUPT = /[\uFFFD\u0000\u0305\u239B-\u23BD]|[a-z]-(?:A|An|The|In|This|It|We|On|For|To|As)\s/;
export const BAD_SUBJECT = /^(?:This|These|Those|That|It|They|We|Our|Their|Its|There|Here|Which|What|Such|Another|Each|Both|Some|Most|All|Many|Other|One|Two|Three|First|Second|Third|Finally|Thus|However|Also|Moreover|Furthermore|Additionally|Therefore|Hence|Overall|In|For|As|On|At|By|With|From|To|When|While|If|Since|Although|Because|Among|Despite|Within|Without|Under|During|After|Before|Between|Through|Across|Over|Into|Based|According|Using|Given|Due)\b|^The\s+(?:paper|work|study|research|analysis|goal|aim|purpose|rest|number|following|above|main|key|first|second|third|remaining)\b/i;
