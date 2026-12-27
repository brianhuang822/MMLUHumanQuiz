// Pure quiz logic: no DOM, no network, so tools/test.mjs can run it in Node.

export const LENGTH = 20;
export const EXPERT = 89.8; // Hendrycks et al. 2020, section 3
export const CROWD = 34.5;

export const MODES = {
  all: ['Everything', () => true],
  stem: ['STEM', s => s.group === 'STEM'],
  humanities: ['Humanities', s => s.group === 'Humanities'],
  social: ['Social sciences', s => s.group === 'Social sciences'],
  business: ['Business and health', s => s.group === 'Business and health'],
  school: ['High school level', s => s.level === 'high_school'],
  college: ['College level', s => s.level === 'college'],
  professional: ['Professional exams', s => s.level === 'professional'],
};

// The well-known models shown by default, out of everything in index.json.
export const ROSTER = [
  'anthropic_claude-3-5-sonnet-20241022', 'deepseek-ai_deepseek-v3', 'google_gemini-1.5-pro-002', 'anthropic_claude-3-opus-20240229',
  'meta_llama-3.1-405b-instruct-turbo', 'openai_gpt-4o-2024-08-06', 'openai_gpt-4-0613', 'openai_gpt-4-turbo-2024-04-09',
  'openai_gpt-4o-mini-2024-07-18', 'anthropic_claude-3-haiku-20240307', 'google_gemini-1.0-pro-001', 'meta_llama-2-70b',
  'openai_gpt-3.5-turbo-0613', 'meta_llama-3-8b', 'mistralai_mistral-7b-v0.1', 'meta_llama-2-7b',
];
export const FAMOUS = [
  'openai_gpt-3.5-turbo-0613', 'openai_gpt-4-0613', 'openai_gpt-4o-2024-08-06',
  'anthropic_claude-3-5-sonnet-20241022', 'google_gemini-1.5-pro-002', 'deepseek-ai_deepseek-v3',
];

export function subjectName(id) {
  const small = { us: 'US', and: 'and' };
  const words = id.replace('high_school_', '').split('_').map(w => small[w] || w);
  const name = words.join(' ').replace(/^./, c => c.toUpperCase());
  return id.startsWith('high_school_') ? `${name} (high school)` : name;
}

export function modeName(mode) {
  return MODES[mode]?.[0] ?? subjectName(mode);
}

// Same seed, same numbers, in every browser: this is what makes challenge links work.
export function random(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function isMode(index, mode) {
  return Object.hasOwn(MODES, mode) || index.subjects.some(s => s.id === mode);
}

// 20 questions spread as evenly as possible over the mode's subjects.
// Mixed quizzes use only questions MMLU-Redux checked; a single subject uses everything not known to be broken.
export function pick(index, mode, seed) {
  const rand = random(`${mode}/${seed}`);
  const mixed = Object.hasOwn(MODES, mode);
  const subjects = shuffle(index.subjects.filter(mixed ? MODES[mode][1] : s => s.id === mode), rand);
  const picks = [];
  subjects.forEach((s, k) => {
    const want = Math.floor(LENGTH / subjects.length) + (k < LENGTH % subjects.length ? 1 : 0);
    const used = new Set();
    while (used.size < want) used.add(Math.floor(rand() * (mixed ? s.v : s.n)));
    for (const i of used) picks.push({ s: s.id, i, checked: i < s.v });
  });
  return shuffle(picks, rand);
}

export const count = (answers, questions) => questions.reduce((n, q, i) => n + (answers[i] === q.key), 0);

// Every model's score on exactly these questions, best first.
export function standings(models, questions) {
  return models
    .map((m, i) => ({ ...m, got: questions.reduce((n, q) => n + (q.models[i] === q.key), 0), letters: questions.map(q => q.models[i]).join('') }))
    .sort((a, b) => b.got - a.got || b.score - a.score);
}

// The strongest well-known model (by its overall MMLU score) that this result beats, failing that any model it beats, or ties.
export function verdict(mine, table) {
  const known = table.filter(m => ROSTER.includes(m.id)).sort((a, b) => b.score - a.score);
  if (table.every(m => mine > m.got)) return { kind: 'all', rival: known[0], total: table.length };
  const beaten = known.find(m => mine > m.got) ?? [...table].sort((a, b) => b.score - a.score).find(m => mine > m.got);
  if (beaten) return { kind: 'beat', rival: beaten };
  const tied = known.find(m => mine === m.got);
  if (tied) return { kind: 'tie', rival: tied };
  return { kind: 'lost', rival: known.at(-1) };
}

// Where at least 15 of the 20 strongest models agree on an answer the key calls wrong: { letter, n }, or null.
// index.json lists models strongest first, so theirs are the first 20 letters.
export function dissent(q) {
  const top = [...q.models.slice(0, 20)];
  for (const letter of 'ABCD') {
    const n = top.filter(a => a === letter).length;
    if (letter !== q.key && n >= 15) return { letter, n };
  }
  return null;
}

// Turns plain-text maths such as x^2, 10^-3, Z_7 and x_(n+1) into superscripts and subscripts.
// Takes HTML that is already escaped. Fill-in blanks and names like coin_counter stay as they are.
const GROUP = String.raw`\(((?:[^()]|\([^()]*\))*)\)|\{([^{}]*)\}`;
const SUP = new RegExp(String.raw`(\S)\^(?:${GROUP}|(th\b|[-+−–]?\d+|[-+−–]?[A-Za-z](?![A-Za-z]{2})|[-+*]))`, 'g');
const SUB = new RegExp(String.raw`([A-Za-z0-9])_(?:${GROUP})`, 'g');
const INDEXED = /(^|[^A-Za-z_])((?:[A-Za-zα-ω]_(?:\d+|sp\b|eq\b|max\b|[A-Za-z](?![A-Za-z]{2})))+)/g;
export function maths(html) {
  const sup = s => s.replace(SUP, (_, base, a, b, c) => `${base}<sup>${sup(a ?? b ?? c)}</sup>`);
  return sup(html)
    .replace(/\bsqrt(?=\()/g, '√')
    .replace(SUB, (_, base, a, b) => `${base}<sub>${a ?? b}</sub>`)
    .replace(/\b(log|lim)_(\d+|[a-z])/g, '$1<sub>$2</sub>')
    .replace(/([A-Z])_(\d+)/g, '$1<sub>$2</sub>') // CO_2
    .replace(INDEXED, (_, before, run) => before + run.replace(/([A-Za-zα-ω])_(\d+|sp|eq|max|[A-Za-z])/g, '$1<sub>$2</sub>'));
}

// The first model, by release date, whose published average reached this percentage.
// Rows added live are left out: Kaggle gives their test date, not their release date.
export function era(rows, pct) {
  return [...rows].sort((a, b) => a.date.localeCompare(b.date)).find(r => !r.tested && r.score >= pct) ?? null;
}

// 95% Wilson interval, in percent.
export function interval(correct, total) {
  if (!total) return [0, 100];
  const z = 1.96, p = correct / total, d = 1 + z * z / total;
  const mid = (p + z * z / (2 * total)) / d;
  const half = z * Math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / d;
  return [Math.max(0, mid - half) * 100, Math.min(1, mid + half) * 100];
}

export function localDate(d = new Date()) {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

export function quizLink(base, quiz, score) {
  const p = new URLSearchParams(quiz.day ? { d: quiz.day } : { m: quiz.mode, s: quiz.seed });
  if (score !== undefined) p.set('b', score);
  return `${base}?${p}`;
}

// Reads a quiz out of a link. Links come from other people, so anything unexpected is ignored.
export function readLink(search, index) {
  const p = new URLSearchParams(search);
  const b = /^\d{1,2}$/.test(p.get('b') ?? '') && +p.get('b') <= LENGTH ? +p.get('b') : undefined;
  const day = p.get('d');
  if (/^\d{4}-\d\d-\d\d$/.test(day ?? '')) return { mode: 'all', seed: `daily-${day}`, day, target: b };
  const mode = p.get('m'), seed = p.get('s');
  if (mode && isMode(index, mode) && /^[a-z0-9]{1,16}$/.test(seed ?? '')) return { mode, seed, target: b };
  return null;
}

export function shareText({ title, mine, result, marks, link }) {
  const line = {
    all: () => `I beat all ${result.total} AI models on the same questions.`,
    beat: () => `I beat ${result.rival.name} (${result.rival.got}/${LENGTH}) on the same questions.`,
    tie: () => `I tied ${result.rival.name} on the same questions.`,
    lost: () => 'The machines won this one. Can you do better?',
  }[result.kind]();
  const squares = marks.map((m, i) => (m ? '🟩' : '🟥') + (i === LENGTH / 2 - 1 ? '\n' : '')).join('');
  return `${title}: ${mine}/${LENGTH}\n${line}\n${squares}\n${link}`;
}

// Adds models Kaggle has tested since the saved snapshot. Returns only well-formed new rows.
export function newKaggleRows(json, scores) {
  const have = new Set([...scores.skip, ...scores.rows.map(r => r.id)]);
  return (Array.isArray(json?.rows) ? json.rows : []).flatMap(r => {
    const res = r?.taskResults?.[0]?.result, score = res?.numericResult?.value * 100;
    const id = r?.modelVersionSlug, name = r?.modelVersionName || id, date = String(res?.evaluationDate).slice(0, 10);
    if (typeof id !== 'string' || typeof name !== 'string' || have.has(id)) return [];
    if (!(score > 25 && score <= 100) || !/^20\d\d-\d\d-\d\d$/.test(date)) return [];
    return [{ id, name: name.slice(0, 40), org: '', date, score: Math.round(score * 10) / 10, src: 'kaggle', tested: true }];
  });
}
