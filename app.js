import {
  LENGTH, EXPERT, CROWD, MODES, ROSTER, FAMOUS, subjectName, modeName, isMode, pick, count, standings, verdict, dissent, maths, era, interval,
  localDate, quizLink, readLink, shareText, newKaggleRows,
} from './core.js?v=3'; // same number as in index.html

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const BASE = location.origin + location.pathname;
const REPO = 'https://github.com/brianhuang822/MMLUHumanQuiz';
const MONTH = new Intl.DateTimeFormat('en-CA', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const month = iso => MONTH.format(new Date(iso));
const LONG_MONTH = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const rich = s => maths(esc(s));
const pctText = n => `${Math.round(n * 10) / 10}%`;

// Raise this whenever data/q/ is rebuilt. Quizzes saved against older questions are then dropped instead of misgraded.
const DATA = 3;

let index, scores, challenge;
let quiz = null; // { mode, seed, day?, target?, slot, questions, answers }

/* ── saved progress (this browser only) ── */

const KEY = 'mmlu-human-quiz';
// today: today's 20, part done. current: any other quiz, part done. daily: today's finished result.
let saved = { today: null, current: null, daily: null, history: [] };
try {
  const s = JSON.parse(localStorage.getItem(KEY));
  if (s && Array.isArray(s.history)) saved = s;
} catch { /* private mode or damaged data: start fresh */ }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* storage blocked: the quiz still works */ }
}

/* ── loading ── */

async function json(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
const shards = new Map();
function shard(name) {
  if (!shards.has(name)) shards.set(name, json(`data/${name}.json?v=${DATA}`).catch(e => { shards.delete(name); throw e; }));
  return shards.get(name);
}
async function loadQuestions(mode, seed) {
  return Promise.all(pick(index, mode, seed).map(async p => {
    const file = `${p.s}-${Math.floor(p.i / index.shard)}`, n = p.i % index.shard;
    // The quiz still works if the explanations don't load.
    const [qs, whys] = await Promise.all([shard(`q/${file}`), shard(`why/${file}`).catch(() => [])]);
    const [text, a, b, c, d, key, models] = qs[n], [haiku, why, stronger] = whys[n] ?? [];
    return { ...p, text, options: [a, b, c, d], key, models, haiku, why, stronger };
  }));
}

/* ── answer sheet ── */

// `key` grades the sheet: wrong answers get a cross and a red ring on the right bubble.
function sheet({ name, answers, key = '', label }) {
  const row = i => {
    const x = i < 10 ? 14 : 172, y = 62 + (i % 10) * 25, wrong = key && answers[i] !== key[i];
    const bubbles = [...'ABCD'].map((l, k) => {
      const cx = x + 40 + k * 25, on = answers[i] === l;
      return `<ellipse cx="${cx}" cy="${y}" rx="${on ? 10.5 : 9.5}" ry="${on ? 8.5 : 7.5}" fill="${on ? '#2b2c30' : 'none'}" stroke="${on ? '#2b2c30' : '#1746c7'}" stroke-width="1.2"/>`
        + (on ? '' : `<text x="${cx}" y="${y + 3.4}" font-size="9.5" text-anchor="middle" fill="#1746c7">${l}</text>`)
        + (wrong && key[i] === l ? `<ellipse cx="${cx}" cy="${y}" rx="12" ry="10" fill="none" stroke="#d22f1c" stroke-width="2.2"/>` : '');
    }).join('');
    const mark = key ? `<text x="${x + 134}" y="${y + 5}" font-size="14" font-weight="800" text-anchor="middle" fill="${wrong ? '#d22f1c' : '#0b7038'}">${wrong ? '✗' : '✓'}</text>` : '';
    return `<text x="${x + 21}" y="${y + 4}" font-size="11.5" font-weight="600" text-anchor="end" fill="#1746c7">${i + 1}</text>${bubbles}${mark}`;
  };
  const timing = Array.from({ length: 11 }, (_, i) => `<rect x="0" y="${34 + i * 25}" width="9" height="6" fill="#2b2c30"/>`).join('');
  return `<svg class="sheet" viewBox="0 0 326 306" role="img" aria-label="${esc(label ?? name)}">${timing}
    <text x="20" y="28" font-size="17" font-weight="800" fill="#17181c">${esc(name)}</text>
    <path d="M20 37H312M163 48V296" stroke="#1746c7" stroke-width="1.2" fill="none"/>
    ${Array.from({ length: LENGTH }, (_, i) => row(i)).join('')}</svg>`;
}
const PENCIL = `<svg class="pencil" viewBox="0 0 300 40"><path d="M0 20 44 3V37Z" fill="#f0d3a4"/><path d="M0 20 15 14.2V25.8Z" fill="#26272b"/>
  <path d="M44 3H236V15H40Z" fill="#ffe07a"/><path d="M40 14.5H236V26H40Z" fill="#ffd02e"/><path d="M40 25.5H236V37H44Z" fill="#dba400"/>
  <path d="M236 2H262V38H236Z" fill="#c9ccd3"/><path d="M243 2V38M250 2V38M257 2V38" stroke="#8f939d" stroke-width="2"/><path d="M262 2H288Q298 2 298 20T288 38H262Z" fill="#f08a86"/></svg>`;

/* ── screens ── */

function show(id) {
  for (const s of ['home', 'quiz', 'results']) $(s).hidden = s !== id;
  scrollTo(0, 0);
}

function renderHome() {
  const day = localDate(), done = saved.daily?.day === day && saved.daily.v === DATA ? saved.daily : null;
  const main = $('startMain'), alt = $('startRandom'), note = $('homeNote');
  if (saved.today && saved.today.day !== day) { // midnight passed mid-quiz
    saved.current ??= saved.today;
    saved.today = null;
  }
  const daily = { mode: 'all', seed: `daily-${day}`, day };
  const random = () => ({ mode: 'all', seed: newSeed() });
  main.textContent = 'Start today’s 20';
  main.onclick = () => start(daily);
  alt.textContent = 'Random 20';
  alt.onclick = () => start(random());
  note.textContent = 'Everyone gets the same 20 today. No sign-up, about 10 minutes.';
  if (done) {
    main.textContent = `See today’s result: ${done.score}/${LENGTH}`;
    main.onclick = () => start({ ...daily, answers: done.answers });
    note.textContent = 'You’ve done today’s 20. A new set arrives at midnight.';
  }
  const { today, current } = saved;
  if (partDone(today)) {
    main.textContent = `Resume at question ${today.answers.length + 1}`;
    main.onclick = () => start(today);
    note.textContent = 'You’re partway through today’s 20.';
  }
  if (partDone(current)) {
    alt.textContent = `Resume ${current.day ? `the ${current.day} quiz` : current.mode === 'all' ? 'random 20' : modeName(current.mode)}`;
    alt.onclick = () => start(current);
  }
  if (challenge) {
    const what = challenge.day ? 'the daily 20' : modeName(challenge.mode);
    $('lede').textContent = challenge.target === undefined
      ? `Someone sent you 20 questions (${what}). See if you can beat them, and the AI models that already took them.`
      : `Someone got ${challenge.target} out of ${LENGTH} on these questions (${what}). Beat them, and the AI models that already took them.`;
    main.textContent = 'Take the challenge';
    main.onclick = () => start(challenge);
    note.textContent = 'You’ll get exactly the same 20 questions they did.';
  }
  main.disabled = alt.disabled = !index;

  const right = saved.history.reduce((n, h) => n + h.score, 0), total = saved.history.length * LENGTH;
  $('record').hidden = !total;
  if (total) {
    const [lo, hi] = interval(right, total).map(Math.round);
    $('record').textContent = `Your running score: ${pctText(100 * right / total)} over ${total} questions. Your true level is likely between ${lo}% and ${hi}%.`;
  }
}
const newSeed = () => Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36)).join('').slice(0, 8);
const isQuiz = q => Boolean(q && index && q.v === DATA && /^[A-D]{0,20}$/.test(q.answers) && isMode(index, q.mode));
const partDone = q => isQuiz(q) && q.answers.length < LENGTH;
// Kept in the browser's history entry too, so a refresh, or a phone dropping the tab, comes back to the same place.
const snapshot = () => ({ v: DATA, mode: quiz.mode, seed: quiz.seed, day: quiz.day, target: quiz.target, answers: quiz.answers });

async function start({ mode, seed, day, target, answers = '' }) {
  const buttons = document.querySelectorAll('button');
  buttons.forEach(b => { b.disabled = true; });
  try {
    quiz = { mode, seed, day, target, answers, slot: day === localDate() ? 'today' : 'current', questions: await loadQuestions(mode, seed) };
  } catch (e) {
    console.error(e);
    toast('The questions didn’t load. Check your connection and try again.');
    return;
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
  challenge = null;
  if (history.state?.quiz) history.replaceState({ quiz: snapshot() }, '', BASE);
  else history.pushState({ quiz: snapshot() }, '', BASE);
  if (answers.length === LENGTH) return finish();
  show('quiz');
  renderQuestion();
}

function renderQuestion() {
  const i = quiz.answers.length, q = quiz.questions[i];
  $('where').textContent = `Question ${i + 1} of ${LENGTH}: ${subjectName(q.s)}`;
  $('question').innerHTML = rich(q.text);
  $('question').classList.toggle('long', q.text.length > 320);
  $('options').innerHTML = q.options.map((o, k) =>
    `<button data-letter="${'ABCD'[k]}"><span class="bubble">${'ABCD'[k]}</span><span>${rich(o)}</span><span class="mark"></span></button>`).join('');
  $('feedback').innerHTML = '';
  drawProgress(i);
  scrollTo(0, 0);
  $('question').focus({ preventScroll: true });
}

function drawProgress(now) {
  $('strip').innerHTML = quiz.questions.map((_, k) => `<i class="${k < quiz.answers.length ? 'on' : k === now ? 'now' : ''}"></i>`).join('');
  $('side').innerHTML = sheet({ name: 'Your answers', answers: quiz.answers, label: `Your answer sheet, ${quiz.answers.length} of ${LENGTH} filled in` });
}

function modelsOn(q) {
  return `<ul class="models">${FAMOUS.map(id => {
    const k = index.models.findIndex(m => m.id === id), a = q.models[k];
    return `<li><span>${esc(index.models[k].name)}</span>${a === q.key ? `<span class="ok">✓ ${a}</span>` : `<span class="no">✗ ${a === '-' ? 'no answer' : a}</span>`}</li>`;
  }).join('')}</ul>`;
}
function dissentNote(q) {
  const d = dissent(q);
  return d ? `<p class="small">${d.n} of the 20 strongest models picked ${d.letter} instead. Either they share a blind spot or the answer key is wrong.</p>` : '';
}
function whyNote(q) {
  if (!q.why) return '';
  const by = !q.stronger ? 'Explained by Claude Haiku 5.5, which got this right.' : q.haiku === q.key ? 'Claude Haiku 5.5 got this right, but a stronger AI explained it.'
    : `Claude Haiku 5.5 picked ${q.haiku}, so a stronger AI explained this one.`;
  return `<div class="why"><p>${rich(q.why)}</p><p class="small">${by} AI explanations can be wrong.</p></div>`;
}
const gotIt = q => [...q.models].filter(a => a === q.key).length;

function dispute(q) {
  const body = `Subject: ${q.s}\nQuestion: ${q.text.slice(0, 1200)}\n\n${q.options.map((o, k) => `${'ABCD'[k]}. ${o}`).join('\n')}\n\nAnswer key says: ${q.key}\nI think it should be: `;
  return `${REPO}/issues/new?${new URLSearchParams({ title: `Answer key: ${q.s} #${q.i}`, body })}`;
}

function answer(letter) {
  const i = quiz.answers.length, q = quiz.questions[i];
  if (i >= LENGTH || $('feedback').innerHTML) return;
  quiz.answers += letter;
  saved[quiz.slot] = quiz.answers.length < LENGTH ? snapshot() : null;
  history.replaceState({ quiz: snapshot() }, '');
  if (quiz.answers.length === LENGTH) record();
  save();

  for (const b of $('options').children) {
    const l = b.dataset.letter;
    b.disabled = true;
    b.classList.toggle('mine', l === letter);
    if (l === q.key) { b.classList.add('right'); b.lastChild.textContent = '✓ Right answer'; }
    else if (l === letter) { b.classList.add('wrong'); b.lastChild.textContent = '✗ Your pick'; }
  }
  const right = letter === q.key, n = gotIt(q), all = index.models.length;
  $('feedback').innerHTML = `<div class="fb">
    <p><strong>${right ? 'Correct.' : `Not quite, it’s ${q.key}.`}</strong> ${n} of ${all} AI models got this one.</p>
    ${whyNote(q)}
    ${modelsOn(q)}
    ${dissentNote(q)}
    ${q.checked ? '' : '<p class="small">Reviewers haven’t checked this question’s answer key.</p>'}
    <div class="row"><button class="btn go" id="next">${quiz.answers.length < LENGTH ? 'Next question' : 'See who you beat'}</button>
    <a class="small" href="${esc(dispute(q))}" target="_blank" rel="noopener">Dispute this answer</a></div></div>`;
  drawProgress(-1);
  $('next').onclick = () => (quiz.answers.length < LENGTH ? renderQuestion() : finish());
  $('next').focus({ preventScroll: true });
  $('feedback').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function record() {
  const score = count(quiz.answers, quiz.questions);
  if (quiz.day === localDate()) saved.daily = { v: DATA, day: quiz.day, answers: quiz.answers, score };
  const id = `${quiz.mode}/${quiz.seed}`; // a replay of the same 20 doesn't count twice
  if (!saved.history.some(h => h.id === id)) saved.history = [...saved.history, { id, score }].slice(-500);
}

/* ── results ── */

function finish() {
  const { questions, answers } = quiz, mine = count(answers, questions), pct = 100 * mine / LENGTH;
  const table = standings(index.models, questions), result = verdict(mine, table), rival = result.rival;
  const beaten = table.filter(m => mine > m.got).length;
  const title = {
    all: `You beat all ${table.length} AI models`, beat: `You beat ${rival.name}`, tie: `You tied ${rival.name}`, lost: 'The machines win this one',
  }[result.kind];
  const friend = quiz.target === undefined ? '' :
    ` ${mine > quiz.target ? 'You also beat' : mine === quiz.target ? 'You tied' : 'You lost to'} your challenger, who got ${quiz.target}.`;
  const [lo, hi] = interval(mine, LENGTH).map(Math.round);
  const first = era(scores.rows, pct), top = [...scores.rows].sort((a, b) => b.score - a.score)[0];
  const key = questions.map(q => q.key).join('');

  $('results').innerHTML = `
    <section class="band hero"><div class="wrap split"><div>
      <h1 class="big" tabindex="-1" id="resultTitle">${esc(title)}</h1>
      <p class="lede">You got ${mine} of ${LENGTH}. ${esc(rival.name)} got ${rival.got} on the same questions. You outscored ${beaten} of ${table.length} models.${friend}</p>
      <div class="row"><button class="btn go" id="openShare">Share result</button><button class="btn ghost" id="copyChallenge">Copy challenge link</button></div>
      <p class="small">The link gives a friend the same ${LENGTH} questions and your score to beat.</p>
    </div><div class="sheets">
      ${sheet({ name: `You: ${mine}`, answers, key, label: `Your graded answer sheet, ${mine} of ${LENGTH}` })}
      ${sheet({ name: `${rival.name}: ${rival.got}`, answers: rival.letters, key, label: `${rival.name}’s graded answer sheet, ${rival.got} of ${LENGTH}` })}
    </div></div></section>

    <section class="band"><div class="wrap">
      <h2>Same ${LENGTH} questions, ranked</h2>
      <ul class="ladder" id="ladder"></ul>
      <button class="link" id="allModels">Show all ${table.length} models</button>
      <p class="small">${LENGTH} questions is a small sample. This score fits a true level anywhere from ${lo}% to ${hi}%, so a one-point win is mostly luck.</p>
    </div></section>

    <section class="band tint"><div class="wrap">
      <h2>${!first ? 'No AI has averaged this high yet' : first === scores.rows[0] ? `Your AI match: ${esc(first.name)}, ${first.date.slice(0, 4)}` : `Ahead of every AI before ${LONG_MONTH.format(new Date(first.date))}`}</h2>
      <p>${first ? `${esc(first.name.replace(' (launch)', ''))} was the first model here to average ${pctText(pct)} or better on the full exam.` : `The best average on the full exam is ${pctText(top.score)}, by ${esc(top.name)}.`}
        ${pct < 60 ? `People with no special training averaged ${CROWD}%.` : ''}
        ${first && first !== top ? `Today’s best, ${esc(top.name)}, averages ${pctText(top.score)}: about ${Math.round(top.score / 100 * LENGTH)} of ${LENGTH}.` : ''}
        These averages include the broken questions this quiz leaves out, which costs models about 2 points.</p>
      <div class="chart" id="resultChart"></div>
    </div></section>

    <section class="band"><div class="wrap">
      <h2>Review your answers</h2>
      <div class="review">${questions.map((q, i) => review(q, i, answers[i])).join('')}</div>
      <div class="row"><button class="btn go" id="again">Play another 20</button><button class="btn plain" id="goHome">Back to start</button></div>
    </div></section>`;

  const ladder = everyone => {
    const rows = table.filter(m => everyone || ROSTER.includes(m.id)).map(m => ({ name: m.name, got: m.got }));
    const at = rows.findIndex(r => r.got <= mine);
    rows.splice(at < 0 ? rows.length : at, 0, { name: 'You', got: mine, you: true });
    $('ladder').innerHTML = rows.map(r => `<li class="${r.you ? 'you' : ''}"><span>${esc(r.name)}</span><span><span class="bar" style="display:block;width:${100 * r.got / LENGTH}%"></span></span><b>${r.got}</b></li>`).join('');
  };
  ladder(false);
  $('allModels').onclick = e => { ladder(true); e.target.remove(); };
  $('again').onclick = () => start({ mode: quiz.mode, seed: newSeed() });
  $('goHome').onclick = () => history.back();
  const link = quizLink(BASE, quiz, mine);
  $('copyChallenge').onclick = () => copy(link, 'Challenge link copied');
  $('openShare').onclick = () => openShare({ mine, result, link, marks: questions.map((q, i) => answers[i] === q.key), title });
  show('results');
  chart($('resultChart'), scores.rows, pct);
  $('resultTitle').focus({ preventScroll: true });
}

function review(q, i, a) {
  const right = a === q.key;
  return `<details><summary><span class="${right ? 'ok' : 'no'}">${right ? '✓' : '✗'}</span><span>${i + 1}</span><span>${rich(q.text.replace(/^This question refers to the following information\.\s*/, '').slice(0, 160))}</span></summary>
    <div class="body"><p class="small">${esc(subjectName(q.s))}. ${gotIt(q)} of ${index.models.length} AI models got it.</p>
    ${q.text.length > 160 ? `<p class="full">${rich(q.text)}</p>` : ''}
    <ol>${q.options.map((o, k) => {
      const l = 'ABCD'[k];
      return `<li>${l}. ${rich(o)}${l === q.key ? ' <span class="ok">✓ right answer</span>' : l === a ? ' <span class="no">✗ your pick</span>' : ''}</li>`;
    }).join('')}</ol>${whyNote(q)}${modelsOn(q)}${dissentNote(q)}
    <a class="small" href="${esc(dispute(q))}" target="_blank" rel="noopener">Dispute this answer</a></div></details>`;
}

/* ── sharing ── */

async function card({ mine, title, result, marks }) {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 630;
  const g = c.getContext('2d'), font = (w, s) => { g.font = `${w} ${s}px Archivo, 'Helvetica Neue', Arial, sans-serif`; };
  await document.fonts?.load("800 60px Archivo").catch(() => {});
  g.fillStyle = '#1746c7'; g.fillRect(0, 0, 1200, 630);
  g.fillStyle = '#ffd02e'; font(800, 190); g.fillText(`${mine}/${LENGTH}`, 64, 226);
  g.fillStyle = '#fff';
  let size = 66;
  for (font(800, size); g.measureText(title.replace(/^You/, 'I')).width > 1072; font(800, size)) size -= 2;
  g.fillText(title.replace(/^You/, 'I'), 64, 326);
  font(500, 32);
  g.fillText({ all: 'on the same 20 exam questions', beat: `It got ${result.rival.got} on the same 20 exam questions`, tie: 'on the same 20 exam questions', lost: 'Can you do better on the same 20 questions?' }[result.kind], 64, 376);
  marks.forEach((ok, i) => { // no letters, so the card gives nothing away
    const x = 110 + (i % 10) * 109, y = 440 + Math.floor(i / 10) * 68;
    g.beginPath(); g.ellipse(x, y, 45, 28, 0, 0, 7);
    if (ok) { g.fillStyle = '#ffd02e'; g.fill(); } else { g.strokeStyle = '#ffffffb0'; g.lineWidth = 3; g.stroke(); }
    g.beginPath(); g.lineWidth = 5; g.lineCap = g.lineJoin = 'round';
    if (ok) { g.strokeStyle = '#17181c'; g.moveTo(x - 11, y); g.lineTo(x - 3, y + 9); g.lineTo(x + 12, y - 9); }
    else { g.strokeStyle = '#ffffffb0'; g.moveTo(x - 9, y - 9); g.lineTo(x + 9, y + 9); g.moveTo(x + 9, y - 9); g.lineTo(x - 9, y + 9); }
    g.stroke();
  });
  g.fillStyle = '#fff'; font(700, 30); g.fillText('Are you smarter than AI?', 64, 592);
  font(500, 26); g.textAlign = 'right'; g.fillText((location.host + location.pathname).replace(/\/$/, ''), 1136, 592);
  return new Promise(done => { c.toBlob(done, 'image/png'); });
}

let shareUrl;
async function openShare(r) {
  const text = shareText({ ...r, title: quiz.day ? `MMLU Human Quiz ${quiz.day}` : `MMLU Human Quiz, ${modeName(quiz.mode)}` });
  const blob = await card(r), file = new File([blob], 'mmlu-human-quiz.png', { type: 'image/png' });
  URL.revokeObjectURL(shareUrl);
  shareUrl = URL.createObjectURL(blob);
  $('shareImage').src = $('shareSave').href = shareUrl;
  $('shareImage').alt = `Result card: ${r.mine} of ${LENGTH}. ${r.title.replace(/^You/, 'I')}.`;
  const data = navigator.canShare?.({ files: [file] }) ? { files: [file], text } : { text };
  $('shareNative').hidden = !navigator.share;
  $('shareNative').onclick = () => navigator.share(data).catch(e => { if (e.name !== 'AbortError') copy(text, 'Sharing failed, so the text was copied instead'); });
  $('shareCopy').onclick = () => copy(text, 'Result copied');
  $('share').showModal();
}
$('shareClose').onclick = () => $('share').close();

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    prompt('Copy this:', text);
  }
}
let toastTimer;
function toast(message) {
  // A modal dialog sits above the page, so the message has to be inside it to be seen.
  ($('share').open ? $('share') : document.body).append($('toast'));
  $('toast').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 2600);
}

/* ── score chart ── */

const SOURCES = { paper: ['Original papers', '--s1'], helm: ['Stanford HELM', '--s2'], kaggle: ['Kaggle', '--s3'] };
const LABELS = { 'GPT-2': 'end', 'GPT-3': 'end', 'GPT-4 (launch)': 'end', 'GPT-5': 'middle', 'Gemini 4 Argon': 'end', 'Llama 2 7B': 'end' };

function chart(el, rows, you) {
  el.innerHTML = `<div class="legend">${Object.values(SOURCES).map(([n, c]) => `<span><i style="background:var(${c})"></i>${n}</span>`).join('')}</div><svg role="img" aria-label="Scatter chart of ${rows.length} AI models’ MMLU averages by release date, rising from 32% for GPT-2 in 2019 to ${Math.max(...rows.map(r => r.score))}% in 2026"></svg><div class="tip" hidden></div>`;
  const svg = el.querySelector('svg'), tip = el.querySelector('.tip');
  let points = [];
  const draw = () => {
    const w = svg.clientWidth;
    if (!w) return;
    const h = w < 600 ? 360 : 440, L = 36, R = 10, T = 14, B = 28;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.style.height = `${h}px`;
    const t0 = Date.UTC(2019, 6), last = new Date(rows.at(-1).date), t1 = Date.UTC(last.getUTCFullYear() + (last.getUTCMonth() > 8 ? 1 : 0), last.getUTCMonth() > 8 ? 1 : 12);
    const x = t => L + (w - L - R) * (t - t0) / (t1 - t0), y = s => T + (h - T - B) * (100 - s) / 80;
    const guide = (s, label, { strong, right, dx = 6, below } = {}) => `<path d="M${L} ${y(s)}H${w - R}" stroke="var(${strong ? '--ink' : '--soft'})" stroke-width="${strong ? 2.5 : 1.5}" stroke-dasharray="${strong ? 'none' : '6 4'}"/><text class="name" text-anchor="${right ? 'end' : 'start'}" x="${right ? w - R - 6 : L + dx}" y="${y(s) + (below ? 16 : -6)}">${label}</text>`;
    let s = [20, 40, 60, 80, 100].map(v => `<path d="M${L} ${y(v)}H${w - R}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('');
    for (let yr = 2020; Date.UTC(yr) <= t1; yr += w < 420 ? 2 : 1) s += `<text x="${x(Date.UTC(yr))}" y="${h - 8}" text-anchor="middle">${yr}</text>`;
    points = rows.map(r => ({ r, x: x(new Date(r.date)), y: y(r.score) }));
    // Labels sit where the plot is empty: top left for high lines, bottom right for low ones.
    s += guide(CROWD, `Crowd workers ${CROWD}%`, { right: true, below: !(you < CROWD) });
    s += guide(EXPERT, `${w < 420 ? 'Experts, est.' : 'Human experts, estimated'} ${EXPERT}%`, { dx: Math.abs(you - EXPERT) < 6 ? 84 : 6 });
    s += points.map(p => `<circle cx="${p.x}" cy="${p.y}" r="5" fill="var(${SOURCES[p.r.src][1]})" stroke="var(--tint)" stroke-width="1.5"/>`).join('');
    s += points.filter(p => LABELS[p.r.name] && (w > 820 || p.r.name !== 'GPT-5')).map(p => {
      const a = LABELS[p.r.name], up = a === 'middle' || p.r.name === 'Gemini 4 Argon';
      return `<text class="name" text-anchor="${a}" x="${p.x + (up ? 0 : -9)}" y="${p.y + (up ? -10 : 4)}">${esc(p.r.name.replace(' (launch)', ''))}</text>`;
    }).join('');
    if (you !== undefined) s += guide(you, `You ${pctText(you)}`, { strong: true, right: you < 60, below: you < CROWD });
    svg.innerHTML = s + `<circle class="halo" r="8" fill="none" stroke="var(--ink)" stroke-width="2" visibility="hidden"/>`;
  };
  svg.onpointermove = svg.onpointerdown = e => {
    const box = svg.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
    const near = points.map(p => [Math.hypot(p.x - px, p.y - py), p]).sort((a, b) => a[0] - b[0])[0];
    const halo = svg.querySelector('.halo'), hit = near && near[0] < 28;
    tip.hidden = !hit; halo.setAttribute('visibility', hit ? 'visible' : 'hidden');
    if (!hit) return;
    const { r, x, y } = near[1];
    halo.setAttribute('cx', x); halo.setAttribute('cy', y);
    tip.innerHTML = `<b>${esc(r.name)}</b><br>${pctText(r.score)}, ${r.tested ? 'tested ' : ''}${month(r.date)}<br>${SOURCES[r.src][0]}`;
    tip.style.left = `${Math.max(0, Math.min(x - tip.offsetWidth / 2, box.width - tip.offsetWidth))}px`;
    tip.style.top = `${svg.offsetTop + (y > 90 ? y - tip.offsetHeight - 14 : y + 14)}px`;
  };
  svg.onpointerleave = () => { tip.hidden = true; svg.querySelector('.halo')?.setAttribute('visibility', 'hidden'); };
  el.observer?.disconnect();
  el.observer = new ResizeObserver(draw);
  el.observer.observe(svg);
}

function renderScores() {
  const passed = scores.rows.find(r => r.score >= EXPERT);
  const above = scores.rows.filter(r => r.score >= EXPERT).length;
  $('scoresNote').textContent = `${above} of these ${scores.rows.length} models beat the ${EXPERT}% estimated for human experts, starting with ${passed.name} in ${month(passed.date)}. Each source tests a little differently, so gaps of a few points between colours don’t mean much.`;
  chart($('homeChart'), scores.rows);
  $('scoreTable').innerHTML = `<thead><tr><th>Model</th><th>Released</th><th>Source</th><th class="n">Score</th></tr></thead><tbody>${[...scores.rows].sort((a, b) => b.score - a.score).map(r =>
    `<tr><td>${esc(r.name)}${r.org ? `<br><span class="small">${esc(r.org)}</span>` : ''}</td><td>${r.tested ? 'Tested ' : ''}${month(r.date)}</td><td>${r.url ? `<a href="${esc(r.url)}">Paper</a>` : SOURCES[r.src][0]}</td><td class="n">${pctText(r.score)}</td></tr>`).join('')}</tbody>`;
}

// Picks up models Kaggle tested after data/scores.json was built. If Kaggle is down or changes, the saved scores stand.
async function refreshScores() {
  try {
    const r = await fetch('https://www.kaggle.com/api/v1/benchmarks/open-benchmarks/mmlu/leaderboard', { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000) });
    const extra = newKaggleRows(await r.json(), scores);
    if (!extra.length) return;
    scores.rows = [...scores.rows, ...extra].sort((a, b) => a.date.localeCompare(b.date));
    renderScores();
  } catch { /* keep the saved scores */ }
}

/* ── start-up ── */

$('options').onclick = e => { const b = e.target.closest('button'); if (b) answer(b.dataset.letter); };
$('quit').onclick = () => history.back();
$('copyQuestion').onclick = () => {
  const q = quiz.questions[$('feedback').innerHTML ? quiz.answers.length - 1 : quiz.answers.length];
  copy(`${q.text}\n\n${q.options.map((o, k) => `${'ABCD'[k]}. ${o}`).join('\n')}`, 'Question copied');
};
addEventListener('keydown', e => {
  if ($('quiz').hidden || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const k = 'abcd'.indexOf(e.key.toLowerCase()), n = '1234'.indexOf(e.key), i = k >= 0 && e.key.length === 1 ? k : n;
  if (i >= 0 && e.key) answer('ABCD'[i]);
});
addEventListener('popstate', () => {
  if ($('share').open) $('share').close();
  if (isQuiz(history.state?.quiz)) return start(history.state.quiz);
  renderHome();
  show('home');
});

$('heroArt').innerHTML = sheet({ name: 'Your answers', answers: 'BDA' }) + PENCIL;
$('modes').innerHTML = Object.entries(MODES).map(([id, [name]]) => `<button class="btn plain" data-mode="${id}">${name}</button>`).join('');
$('modes').onclick = e => { const b = e.target.closest('button'); if (b && index) start({ mode: b.dataset.mode, seed: newSeed() }); };
$('subjectForm').onsubmit = e => { e.preventDefault(); if (index) start({ mode: $('subject').value, seed: newSeed() }); };
renderHome();
try {
  [index, scores] = await Promise.all([json(`data/index.json?v=${DATA}`), json('data/scores.json')]);
  challenge = readLink(location.search, index);
  $('subject').innerHTML = index.subjects.map(s => [subjectName(s.id), s.id]).sort((a, b) => a[0].localeCompare(b[0])).map(([n, id]) => `<option value="${id}">${esc(n)}</option>`).join('');
  renderHome();
  renderScores();
  if (isQuiz(history.state?.quiz)) start(history.state.quiz);
  refreshScores();
} catch (e) {
  console.error(e);
  $('homeNote').textContent = 'The quiz data didn’t load. Check your connection and refresh the page.';
}
