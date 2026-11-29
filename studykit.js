// StudyKit engine. Deterministic: no LLM, no network, no database.
// Reads lecture notes, finds definitions and facts, and builds a study pack.
// Everything in the pack is drawn from the buyer's own notes. Output is plain ASCII.

function hash(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return h >>> 0;
}
function rng(seed) {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function unwrap(raw) {
  let v = raw;
  const keys = ['text', 'requirement', 'requirements', 'requirementText', 'input', 'data', 'content', 'prompt'];
  for (let i = 0; i < 6; i++) {
    if (v && typeof v === 'object') {
      let next;
      for (const k of keys) if (v[k] != null && v[k] !== '') { next = v[k]; break; }
      if (next === undefined) {
        return Object.entries(v).filter(([, x]) => x != null && typeof x !== 'object').map(([k, x]) => `${k}: ${x}`).join('\n');
      }
      v = next; continue;
    }
    if (typeof v === 'string') {
      const s = v.trim();
      if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('"') && s.endsWith('"'))) {
        try { v = JSON.parse(s); continue; } catch { /* plain text */ }
      }
      return s;
    }
    break;
  }
  return String(v ?? '').trim();
}

export function ascii(s) {
  return String(s)
    .replace(/[\u2022\u25CF\u25AA\u2023\u25E6]/g, '-')
    .replace(/[\u2018\u2019\u201B]/g, "'").replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-').replace(/\u2026/g, '...').replace(/\u2192/g, '->')
    .replace(/\u00D7/g, 'x').replace(/\u00B0/g, ' deg')
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
}

const STOP = new Set(('about above after again also although always among another because before being between both cannot could does doing during each either every first from further have having here however into itself just least less like many more most much must never next none often only other others over same several should since some such than that their theirs them then there these they this those through thus under until upon very were what when where whether which while whom whose will with within without would your yours can may might also used using use called known').split(' '));
const NOT_TERM_START = /^(it|this|that|these|those|they|there|he|she|we|you|i|which|what|when|where|here|one|some|many|most|each|both|all|if|as|so|then|thus|however|also|for example|e\.g)\b/i;
const VERBISH = /\b(has|have|had|can|will|would|should|does|do|did|was|were|been|being|which|that|when|where|because|if|as|not|then|but)\b/i;
const NOTE_LABELS = /^(note|notes|example|examples|remember|tip|key|important|summary|recap|todo|question|answer|ex|eg)$/i;

function words(s) { return s.split(/\s+/).filter(Boolean); }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function cutAt(s, n) {
  s = s.trim().replace(/[.;:,\s]+$/, '');
  if (s.length <= n) return s;
  let c = s.slice(0, n);
  const p = Math.max(c.lastIndexOf(','), c.lastIndexOf(';'));
  if (p > n * 0.5) c = c.slice(0, p); else c = c.slice(0, c.lastIndexOf(' '));
  return c.replace(/[.;:,\s]+$/, '');
}

// ---------- request parsing ----------
function splitRequest(text) {
  const grab = (rx) => { const m = text.match(rx); return m ? parseInt(m[1], 10) : null; };
  const counts = {
    mcq: grab(/(\d+)\s*(?:multiple[- ]?choice|mcqs?|mc\b|objective)/i) ?? grab(/(?:^|\n)\s*(?:mcqs?|multiple[- ]choice)\s*[:=]\s*(\d+)/i),
    theory: grab(/(\d+)\s*(?:theory|essay|short[- ]answer|written|practice)/i) ?? grab(/(?:^|\n)\s*(?:theory|essay)\s*[:=]\s*(\d+)/i),
    cards: grab(/(\d+)\s*(?:flash ?cards?|cards)/i) ?? grab(/(?:^|\n)\s*flash ?cards?\s*[:=]\s*(\d+)/i),
  };
  let subject = '';
  const out = [];
  for (let line of text.split(/\r?\n/)) {
    const L = line.trim();
    if (!L) { out.push(''); continue; }
    const lab = L.match(/^(mcqs?|multiple[- ]choice|theory|essay|flash ?cards?|subject|course|topic)\s*[:=]\s*(.+)$/i);
    if (lab) { if (/subject|course|topic/i.test(lab[1])) subject = lab[2].trim(); continue; }
    const isInstr = /\b(turn|convert|generate|create|make|produce|build|give me|prepare)\b/i.test(L) && /\b(notes|questions|flash ?cards?|study pack|quiz|mcq|multiple)/i.test(L) && L.length < 600;
    if (isInstr) {
      const sm = L.match(/(?:these|my|the|this)\s+([A-Za-z][A-Za-z ]{2,30}?)\s+(?:lecture\s+)?notes/i);
      if (sm && !subject) subject = sm[1].trim();
      const ci = L.indexOf(':');
      if (ci > -1 && L.length - ci > 60) { out.push(L.slice(ci + 1).trim()); }
      continue;
    }
    if (/^(include|with|add|plus)\b.*\b(answers?|explanations?)\b.{0,80}$/i.test(L) && L.length < 120) continue;
    line = L.replace(/^notes?\s*[:\-]\s*/i, '');
    if (!line) continue;
    out.push(line);
  }
  return { notes: out.join('\n').trim(), counts, subject };
}

// ---------- notes parsing ----------
function isBullet(s) { return /^([-*+]|\d{1,2}[.)])\s+\S/.test(s); }
function stripBullet(s) { return s.replace(/^([-*+]|\d{1,2}[.)])\s+/, '').trim(); }

function isHeading(L, next) {
  const s = L.trim();
  if (/^#{1,6}\s+\S/.test(s)) return s.replace(/^#{1,6}\s+/, '').replace(/[:\s]+$/, '');
  const w = words(s).length;
  if (w < 1) return null;
  if (s.endsWith(':') && w <= 8 && next) return s.replace(/:+$/, '').replace(/^\d{1,2}[.)]\s+/, '');
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 3 && letters === letters.toUpperCase() && w <= 8 && !/[.!?]$/.test(s)) return cap(s.toLowerCase());
  if (/^(chapter|lecture|unit|week|module|topic|section)\s+\d+/i.test(s) && w <= 10 && !/[.!?]$/.test(s)) return s.replace(/[:\s]+$/, '');
  const numbered = /^\d{1,2}[.)]\s+\S/.test(s);
  const plain = !isBullet(s) || numbered;
  const body = numbered ? stripBullet(s) : s;
  const bw = words(body).length;
  if (plain && next && bw <= 6 && !/[.!?:;,]$/.test(body) && /^[A-Z]/.test(body)
    && !/\s(-|=|->)\s/.test(body) && !/\b(is|are|was|were|has|have|can|will|means|refers)\b/i.test(body)) return body;
  return null;
}

const DEF_DELIM = /^([^:=]{2,60}?)\s*(?::|\s-\s|\s--\s|\s=\s|\s->\s|\s=>\s)\s*(.{12,})$/;
const DEF_COP = /^(?:the |a |an )?([A-Za-z][A-Za-z0-9'()\/ ,\-]{1,55}?)\s+(?:is|are|refers to|is defined as|are defined as|means|is known as|are known as|is called|are called|can be defined as)\s+(.{15,})$/i;

function termOk(term) {
  const t = term.trim();
  const w = words(t);
  if (!w.length || w.length > 6) return false;
  if (NOT_TERM_START.test(t) || NOTE_LABELS.test(t)) return false;
  if (VERBISH.test(t)) return false;
  if (/[.!?;]/.test(t)) return false;
  return true;
}
function parseDef(text) {
  let m = text.match(DEF_DELIM);
  if (m && termOk(m[1]) && !/^(e\.g|i\.e|etc)/i.test(m[2]) && !BAD_DEF.test(m[2].trim())) return { term: tidyTerm(m[1]), def: tidyDef(m[2]) };
  m = text.match(DEF_COP);
  if (m && termOk(m[1]) && !BAD_DEF.test(m[2].trim())) return { term: tidyTerm(m[1]), def: tidyDef(m[2]) };
  return null;
}
const BAD_DEF = /^(about|approximately|around|roughly|nearly|almost|over|under|more than|less than|\d)/i;
function tidyTerm(t) { return cap(t.trim().replace(/^(the|a|an)\s+/i, '').replace(/[,\s]+$/, '')); }
function tidyDef(d) { return d.trim().replace(/[.\s]+$/, ''); }

function sentences(line) {
  return line.split(/(?<=[.!?])\s+(?=[A-Z0-9"(])/).map((x) => x.trim()).filter((x) => words(x).length >= 3);
}

function parseNotes(notes) {
  const lines = notes.split('\n');
  const sections = [];
  let cur = { title: null, units: [] };
  const push = () => { if (cur.units.length) sections.push(cur); };
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i].trim();
    if (!L) continue;
    let next = '';
    for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) { next = lines[j].trim(); break; }
    const h = isHeading(L, next);
    if (h) { push(); cur = { title: h, units: [] }; continue; }
    const body = stripBullet(L);
    const sents = isBullet(L) ? [body] : sentences(body);
    for (const s of (sents.length ? sents : [body])) if (words(s).length >= 3) cur.units.push({ text: s });
  }
  push();
  // headingless notes: chunk into parts
  if (sections.length === 1 && !sections[0].title) {
    const u = sections[0].units;
    const parts = Math.max(1, Math.min(6, Math.round(u.length / 8)));
    const size = Math.ceil(u.length / parts);
    sections.length = 0;
    for (let i = 0; i < parts; i++) sections.push({ title: parts === 1 ? 'Main Notes' : `Part ${i + 1}`, units: u.slice(i * size, (i + 1) * size) });
  }
  sections.forEach((s, i) => { if (!s.title) s.title = `Part ${i + 1}`; });
  return sections;
}

// ---------- analysis ----------
function analyze(sections) {
  const freq = new Map();
  const all = [];
  sections.forEach((sec, si) => sec.units.forEach((u) => { u.sec = si; u.def = parseDef(u.text); all.push(u); }));
  const tok = (s) => (s.toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []).filter((w) => !STOP.has(w));
  for (const u of all) for (const w of new Set(tok(u.text))) freq.set(w, (freq.get(w) || 0) + 1);
  // definitions
  const defs = []; const seen = new Set();
  for (const u of all) if (u.def) {
    const k = u.def.term.toLowerCase();
    if (seen.has(k)) { u.def = null; continue; }
    seen.add(k); defs.push({ ...u.def, sec: u.sec, src: u.text, unit: u });
  }
  for (const d of defs) for (const w of tok(d.term)) freq.set(w, (freq.get(w) || 0) + 2);
  for (const u of all) {
    const ws = tok(u.text);
    let sc = 0; for (const w of ws) sc += Math.min(freq.get(w) || 0, 6);
    u.score = sc / Math.sqrt(Math.max(ws.length, 4)) + (u.def ? 2 : 0) + (/\d/.test(u.text) ? 0.8 : 0);
    u.kw = [...new Set(ws)].sort((a, b) => (freq.get(b) || 0) - (freq.get(a) || 0) || b.length - a.length);
  }
  const numbers = [...new Set(all.flatMap((u) => u.text.match(/\b\d(?:[\d,]*\d)?(?:\.\d+)?%?/g) || []))];
  const keywords = [...freq.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).map(([w]) => w);
  return { all, defs, freq, numbers, keywords, tok };
}

// ---------- builders ----------
export function helpMessage() {
  return ascii([
    'STUDYKIT - input needed',
    '-----',
    'I need your notes to build a study pack (at least a few short paragraphs or about 40 words). Send them as plain text, with optional counts, for example:',
    '',
    '  Turn these biology lecture notes into 20 multiple-choice questions, 5 theory questions and 15 flashcards.',
    '  Cell Structure',
    '  - Mitochondria: organelles that produce ATP through cellular respiration.',
    '  - The nucleus contains the cell\'s DNA and controls gene expression.',
    '',
    'Tips: use headings for topics and "Term: definition" or "X is ..." lines for key ideas. Notes with clear definitions give the best questions.',
  ].join('\n'));
}

export function generate(raw) {
  const text = unwrap(raw).slice(0, 60000);
  const { notes, counts, subject } = splitRequest(text);
  if (words(notes).length < 40) return helpMessage();
  const sections = parseNotes(notes);
  const A = analyze(sections);
  if (A.all.length < 4) return helpMessage();
  const R = rng(hash(notes.toLowerCase().replace(/\s+/g, ' ')));
  const shuffle = (a) => { const c = a.slice(); for (let i = c.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [c[i], c[j]] = [c[j], c[i]]; } return c; };

  const want = {
    mcq: Math.min(counts.mcq ?? 10, 50),
    theory: Math.min(counts.theory ?? 3, 15),
    cards: Math.min(counts.cards ?? 10, 60),
  };

  // ----- helpers -----
  const termPool = (excludeKey, sec) => {
    const same = A.defs.filter((d) => d.sec === sec && d.term.toLowerCase() !== excludeKey);
    const other = A.defs.filter((d) => d.sec !== sec && d.term.toLowerCase() !== excludeKey);
    return { same, other };
  };

  function clozeFor(u) {
    const wc = words(u.text).length;
    if (u.def || wc < 7 || wc > 45) return null;
    const tx = u.text;
    // 1) a defined term that appears in the sentence
    for (const d of A.defs) {
      const rx = new RegExp('\\b' + d.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
      const m = tx.match(rx);
      if (m && m.index > 0) return { kind: 'term', answer: m[0], blanked: tx.replace(rx, '_____'), sec: u.sec, src: tx };
    }
    // 2) a number
    const nums = tx.match(/\b\d(?:[\d,]*\d)?(?:\.\d+)?%?/g) || [];
    const nm = [nums.find((x) => /^\d{4}$/.test(x))].concat(nums).filter(Boolean).map((x) => [x])[0];
    if (nm && !/^\d{1,2}[.)]$/.test(nm[0])) return { kind: 'number', answer: nm[0], blanked: tx.replace(nm[0], '_____'), sec: u.sec, src: tx };
    // 3) a frequent keyword
    const toks = tx.match(/[A-Za-z][A-Za-z'-]{3,}/g) || [];
    let best = null; let bs = 0;
    for (const w of toks) {
      const lw = w.toLowerCase();
      if (STOP.has(lw)) continue;
      const f = A.freq.get(lw) || 0;
      if (f < 2) continue;
      const sc = f * Math.min(w.length, 12);
      if (sc > bs) { bs = sc; best = w; }
    }
    if (best) return { kind: 'word', answer: best, blanked: tx.replace(new RegExp('\\b' + best + '\\b'), '_____'), sec: u.sec, src: tx };
    return null;
  }

  function clozeOptions(c) {
    const ans = c.answer;
    const asCase = (w) => { w = String(w); if (/[A-Z]/.test(w.slice(1))) return w; if (ans === ans.toUpperCase() && ans.length > 1) return w.toUpperCase(); return /^[A-Z]/.test(ans) ? cap(w) : w.charAt(0).toLowerCase() + w.slice(1); };
    let pool = [];
    if (c.kind === 'number') {
      const n = parseFloat(ans.replace(/[,%]/g, ''));
      const suf = ans.endsWith('%') ? '%' : '';
      const dl = ans.replace(/[^\d]/g, '').length;
      const same = A.numbers.filter((x) => x !== ans && (x.endsWith('%') ? '%' : '') === suf && x.replace(/[^\d]/g, '').length === dl);
      const diff = A.numbers.filter((x) => x !== ans && (x.endsWith('%') ? '%' : '') === suf && x.replace(/[^\d]/g, '').length !== dl);
      const year = /^\d{4}$/.test(ans);
      const cand = (year ? [n - 3, n + 2, n + 5, n - 1, n + 10, n - 8]
        : [n * 2, Math.round(n / 2 * 100) / 100, n + Math.max(1, Math.round(n * 0.25)), n - Math.max(1, Math.round(n * 0.25)), n * 10, n + 5, n + 1])
        .filter((x) => x > 0 && x !== n).map((x) => String(x) + suf);
      pool = same.concat(cand, year ? [] : diff);
    } else {
      const lc = ans.toLowerCase();
      const ts = A.defs.map((d) => d.term).filter((t) => t.toLowerCase() !== lc);
      const sameSec = A.defs.filter((d) => d.sec === c.sec).map((d) => d.term).filter((t) => t.toLowerCase() !== lc);
      const kws = A.keywords.filter((k) => k !== lc && !lc.includes(k) && !k.includes(lc)).slice(0, 14).sort((a, b) => Math.abs(a.length - ans.length) - Math.abs(b.length - ans.length)).map((k) => asCase(k));
      const wordsOnly = c.kind === 'word';
      pool = (wordsOnly ? kws.concat(ts) : sameSec.concat(ts, kws)).map(asCase);
    }
    const uniq = []; const seen = new Set([ans.toLowerCase()]);
    for (const p of pool) { const k = String(p).toLowerCase(); if (!seen.has(k) && !c.src.toLowerCase().includes(k)) { seen.add(k); uniq.push(String(p)); } if (uniq.length >= 12) break; }
    const dis = uniq.slice(0, 3);
    return dis.length >= 2 ? dis : null;
  }

  function place(correct, distractors) {
    const opts = shuffle([correct, ...distractors]);
    return { opts, idx: opts.indexOf(correct) };
  }

  // ----- MCQs -----
  function mcqFromDef(d, reverse) {
    const { same, other } = termPool(d.term.toLowerCase(), d.sec);
    if (!reverse) {
      const cd = cutAt(d.def, 110);
      const ranked = (arr) => arr.slice().sort((a, b) => Math.abs(cutAt(a.def, 110).length - cd.length) - Math.abs(cutAt(b.def, 110).length - cd.length));
      const tl = d.term.toLowerCase();
      const pool = ranked(same).concat(ranked(other)).map((x) => cutAt(x.def, 110)).filter((x) => x.toLowerCase().slice(0, 24) !== cd.toLowerCase().slice(0, 24) && x !== cd && !x.toLowerCase().includes(tl));
      const dis = [...new Set(pool)].slice(0, 3);
      if (dis.length < 2) return null;
      const pl = place(cd, dis);
      return { q: `Which of the following best describes "${d.term}"?`, ...pl, correct: cd, why: `From the notes: ${d.src}`, sec: d.sec };
    }
    const dl = d.def.toLowerCase();
    const dis = [...new Set(same.concat(other).map((x) => x.term))].filter((t) => !dl.includes(t.toLowerCase()) && !t.toLowerCase().includes(d.term.toLowerCase()) && !d.term.toLowerCase().includes(t.toLowerCase())).slice(0, 3);
    if (dis.length < 2) return null;
    const pl = place(d.term, dis);
    return { q: `Which term is described by: "${cutAt(d.def, 130)}"?`, ...pl, correct: d.term, why: `From the notes: ${d.src}`, sec: d.sec };
  }
  function mcqFromCloze(c) {
    const dis = clozeOptions(c);
    if (!dis) return null;
    const correct = c.answer;
    const pl = place(correct, dis);
    return { q: `Complete the statement from the notes: "${c.blanked}"`, ...pl, correct, why: `From the notes: ${c.src}`, sec: c.sec };
  }

  const clozes = A.all.map((u) => clozeFor(u)).filter(Boolean);
  const perSecMCQ = sections.map((_, si) => {
    const ds = shuffle(A.defs.filter((d) => d.sec === si));
    const cs = shuffle(clozes.filter((c) => c.sec === si));
    const list = []; let flip = 0;
    while (ds.length || cs.length) {
      if (ds.length) { const d = ds.shift(); list.push(() => mcqFromDef(d, (flip++ % 2) === 1)); }
      if (cs.length) { const c = cs.shift(); list.push(() => mcqFromCloze(c)); }
    }
    return list;
  });
  const mcqs = [];
  const usedQ = new Set();
  for (let round = 0; mcqs.length < want.mcq; round++) {
    let progressed = false;
    for (const list of perSecMCQ) {
      while (list.length && mcqs.length < want.mcq) {
        const q = list.shift()();
        progressed = true;
        if (q && !usedQ.has(q.q)) { usedQ.add(q.q); mcqs.push(q); break; }
      }
    }
    if (!progressed) break;
  }
  // balance answer letters a little: rotate if one letter dominates
  mcqs.forEach((q, i) => {
    if (q.opts.length < 3) return;
    const target = i % q.opts.length;
    if (q.idx !== target) { const o = q.opts.slice(); [o[q.idx], o[target]] = [o[target], o[q.idx]]; q.opts = o; q.idx = target; }
  });

  // ----- flashcards -----
  const cardPool = [];
  const bySec = sections.map((_, si) => {
    const out = [];
    const ds = A.defs.filter((d) => d.sec === si);
    const cs = clozes.filter((c) => c.sec === si);
    const top = A.all.filter((u) => u.sec === si && !u.def).sort((a, b) => b.score - a.score);
    ds.forEach((d) => out.push({ f: `Define: ${d.term}`, b: cap(d.def.endsWith('.') ? d.def : d.def + '.'), sec: si, kind: 0 }));
    cs.forEach((c) => out.push({ f: `Fill in the blank: ${c.blanked}`, b: c.answer, sec: si, kind: 1 }));
    top.slice(0, 4).forEach((u) => out.push({ f: `Recall a key point about "${(u.kw[0] || sections[si].title)}" from "${sections[si].title}".`, b: u.text, sec: si, kind: 2 }));
    return out;
  });
  const cards = []; const usedF = new Set();
  for (let kind = 0; kind <= 2 && cards.length < want.cards; kind++) {
    const lists = bySec.map((l) => l.filter((x) => x.kind === kind));
    let more = true;
    while (more && cards.length < want.cards) {
      more = false;
      for (const l of lists) { if (l.length && cards.length < want.cards) { const c = l.shift(); more = true; if (!usedF.has(c.f)) { usedF.add(c.f); cards.push(c); } } }
    }
  }

  // ----- theory -----
  const causal = A.all.filter((u) => !/^(it|this|that|they|these|those|he|she)\b/i.test(u.text) && /\b(because|therefore|as a result|leads? to|led to|results? in|resulted in|caus(?:e|es|ed|ing)|due to|so that|in order to|consequently)\b/i.test(u.text) && words(u.text).length >= 8);
  const numeric = A.all.filter((u) => { const ns = (u.text.match(/\b\d(?:[\d,]*\d)?(?:\.\d+)?%?/g) || []).filter((x) => !(/^\d{4}$/.test(x) && +x >= 1000 && +x <= 2100)); return (ns.length >= 1 || /[=+*\/^]|\b(calculate|formula|equation|ratio|rate)\b/i.test(u.text)) && words(u.text).length >= 8 && !u.def && !/\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(u.text); });
  const theoryCands = { section: [], def: [], causal: [], compare: [], practice: [] };
  sections.forEach((s, si) => {
    if (s.units.length >= 3) {
      const pts = A.all.filter((u) => u.sec === si).sort((a, b) => b.score - a.score).slice(0, 4).sort((a, b) => A.all.indexOf(a) - A.all.indexOf(b)).map((u) => u.text);
      theoryCands.section.push({ type: 'Theory', q: `Describe and explain the main ideas covered under "${s.title}". Include the key terms and show how the ideas connect.`, pts });
    }
    const ds = A.defs.filter((d) => d.sec === si);
    for (let i = 0; i + 1 < ds.length; i += 2) {
      theoryCands.compare.push({ type: 'Theory', q: `Compare and contrast "${ds[i].term}" and "${ds[i + 1].term}". Explain what each is, what it does, and how they differ.`, pts: [`${ds[i].term}: ${ds[i].def}`, `${ds[i + 1].term}: ${ds[i + 1].def}`, 'Structure your answer around: what each one is, its role or function, and one clear difference.'] });
    }
  });
  A.defs.forEach((d) => {
    const support = A.all.filter((u) => u.sec === d.sec && u !== d.unit && new RegExp('\\b' + d.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(u.text)).slice(0, 2).map((u) => u.text);
    theoryCands.def.push({ type: 'Theory', q: `Define "${d.term}" and explain why it matters, using details from your notes.`, pts: [`${d.term}: ${d.def.endsWith('.') ? d.def : d.def + '.'}`, ...support] });
  });
  causal.forEach((u) => theoryCands.causal.push({ type: 'Theory', q: `Using your notes, explain and justify the following statement: "${u.text}"`, pts: [u.text, ...(A.all[A.all.indexOf(u) + 1] && A.all[A.all.indexOf(u) + 1].sec === u.sec ? [A.all[A.all.indexOf(u) + 1].text] : [])] }));
  numeric.forEach((u) => theoryCands.practice.push({ type: 'Practice', q: `Practice: the notes say "${u.text}" Set up and work through a similar worked example of your own, showing every step.`, pts: [u.text, 'A strong answer states the given values, names the rule or relationship from the notes, shows each step in order, and checks the final result.'] }));
  Object.keys(theoryCands).forEach((k) => { theoryCands[k] = shuffle(theoryCands[k]); });
  const theory = []; const order = ['section', 'def', 'causal', 'compare', 'practice'];
  while (theory.length < want.theory) {
    let got = false;
    for (const k of order) { if (theory.length < want.theory && theoryCands[k].length) { theory.push(theoryCands[k].shift()); got = true; } }
    if (!got) break;
  }

  // ----- render -----
  const L = [];
  const H = (s) => L.push('', `=== ${s} ===`, '');
  const nWords = words(notes).length;
  L.push('STUDYKIT - STUDY PACK', '-----');
  if (subject) L.push(`Subject: ${cap(subject)}`);
  L.push(`Source: ${nWords} words, ${sections.length} topic${sections.length === 1 ? '' : 's'}, ${A.defs.length} key definition${A.defs.length === 1 ? '' : 's'} found`);
  L.push(`Contents: ${mcqs.length} multiple-choice, ${theory.length} theory/practice, ${cards.length} flashcards, answer key with explanations`);
  const short = [];
  if (mcqs.length < want.mcq) short.push(`multiple-choice ${mcqs.length} of ${want.mcq}`);
  if (theory.length < want.theory) short.push(`theory ${theory.length} of ${want.theory}`);
  if (cards.length < want.cards) short.push(`flashcards ${cards.length} of ${want.cards}`);
  if (short.length) L.push(`Note: your notes supported fewer items than requested (${short.join(', ')}). Add more definitions, figures or cause-and-effect statements and resubmit for a larger pack.`);

  H('[1] TOPIC SUMMARIES');
  sections.forEach((s, si) => {
    L.push(`${si + 1}. ${s.title}`);
    const us = A.all.filter((u) => u.sec === si);
    const keep = us.length <= 3 ? us : us.slice().sort((a, b) => b.score - a.score).slice(0, Math.max(3, Math.min(5, Math.ceil(us.length * 0.4)))).sort((a, b) => A.all.indexOf(a) - A.all.indexOf(b));
    keep.forEach((u) => L.push('   - ' + u.text.replace(/\s+/g, ' ')));
    const terms = A.defs.filter((d) => d.sec === si).map((d) => d.term);
    if (terms.length) L.push(`   Key terms: ${terms.join(', ')}`);
    L.push('');
  });

  H('[2] KEY DEFINITIONS');
  if (A.defs.length) A.defs.forEach((d, i) => L.push(`[${i + 1}] ${d.term}: ${d.def.endsWith('.') ? d.def : d.def + '.'}`));
  else L.push('No explicit definitions were detected. Tip: write key ideas as "Term: definition" or "X is ...".');

  H('[3] MULTIPLE-CHOICE QUESTIONS');
  if (!mcqs.length) L.push('Your notes did not contain enough distinct definitions or facts to build multiple-choice questions.');
  mcqs.forEach((q, i) => {
    L.push(`Q${i + 1}. ${q.q}`);
    q.opts.forEach((o, j) => L.push(`   ${String.fromCharCode(65 + j)}) ${o}`));
    L.push('');
  });

  H('[4] THEORY AND PRACTICE QUESTIONS');
  if (!theory.length) L.push('Not enough material for theory questions.');
  theory.forEach((q, i) => { L.push(`T${i + 1}. [${q.type}] ${q.q}`); L.push(''); });

  H('[5] FLASHCARDS');
  if (!cards.length) L.push('Not enough material for flashcards.');
  cards.forEach((c, i) => { L.push(`Card ${i + 1}`); L.push(`   FRONT: ${c.f}`); L.push(`   BACK:  ${c.b}`); L.push(''); });

  H('[6] ANSWER KEY WITH EXPLANATIONS');
  if (mcqs.length) L.push('Multiple-choice answers');
  mcqs.forEach((q, i) => { L.push(`Q${i + 1}: ${String.fromCharCode(65 + q.idx)}) ${q.correct}`); L.push(`   Explanation: ${q.why}`); });
  if (theory.length) { L.push(''); L.push('Theory and practice: points a strong answer covers'); }
  theory.forEach((q, i) => { L.push(`T${i + 1}:`); q.pts.forEach((p) => L.push(`   - ${p}`)); });
  L.push('', '-----', 'End of study pack. Built only from your notes; identical notes give an identical pack. Check any answer against your original material before an exam.');
  return ascii(L.join('\n'));
}
