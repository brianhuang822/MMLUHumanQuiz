// node --test tools/test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as c from '../core.js';

const read = p => JSON.parse(fs.readFileSync(new URL(`../data/${p}`, import.meta.url)));
const index = read('index.json'), scores = read('scores.json');
const all = Object.fromEntries(index.subjects.map(s => [s.id,
  Array.from({ length: Math.ceil(s.n / index.shard) }, (_, k) => read(`q/${s.id}-${k}.json`)).flat()]));
const get = p => { const q = all[p.s][p.i]; return { ...p, text: q[0], options: q.slice(1, 5), key: q[5], models: q[6] }; };

test('every subject is present and full, including the ones that used to load blank', () => {
  assert.equal(index.subjects.length, 57);
  for (const s of index.subjects) {
    assert.equal(all[s.id].length, s.n, s.id);
    assert.ok(s.v >= c.LENGTH && s.n >= s.v, s.id);
  }
  for (const id of ['high_school_european_history', 'high_school_world_history', 'high_school_us_history', 'nutrition']) assert.ok(all[id].length > 150, id);
});

test('every question is complete, clean and answered by every model', () => {
  for (const [id, qs] of Object.entries(all)) for (const q of qs) {
    assert.equal(q.length, 7, id);
    assert.equal(new Set(q.slice(1, 5)).size, 4, `${id}: two identical options`);
    assert.ok(q.slice(0, 5).every(t => typeof t === 'string' && t.trim()), `${id}: ${q[0]}`);
    assert.match(q[5], /^[A-D]$/);
    assert.match(q[6], /^[A-D-]+$/);
    assert.equal(q[6].length, index.models.length);
    assert.doesNotMatch(q.slice(0, 5).join(' '), /\\[a-zA-Z]|[\ufffd\x00\x80-\x9f]/, `${id}: ${q[0]}`);
  }
});

test('every question has an explanation, and corrected keys are in place', () => {
  let n = 0, fixed = 0;
  for (const s of index.subjects) for (let k = 0; k < Math.ceil(s.n / index.shard); k++) {
    const qs = read(`q/${s.id}-${k}.json`), whys = read(`why/${s.id}-${k}.json`);
    assert.equal(whys.length, qs.length, `${s.id}-${k}`);
    whys.forEach(([haiku, why, by, ...more], i) => {
      const at = `${s.id} #${k * index.shard + i}`;
      assert.match(haiku, /^[A-D]$/, at);
      assert.ok(why.length >= 15 && why.length <= 420 && why === why.trim() && /[.!?)”"]$/.test(why), `${at}: ${why}`);
      assert.ok(!more.length && (by === undefined || by === 1 || by === qs[i][5]), at);
      if (by === undefined) assert.equal(haiku, qs[i][5], `${at}: Haiku explained a question it got wrong`);
      if (typeof by === 'string') { fixed++; assert.match(why, /\bcorrected (it|the key)\b/, at); }
      n++;
    });
  }
  assert.deepEqual([n, fixed], [index.subjects.reduce((t, s) => t + s.n, 0), index.fixed]);
});

test('stored answers reproduce the published HELM averages', () => {
  // The pool leaves out broken questions, so models land a little above their published score, never far from it.
  index.models.forEach((m, i) => {
    const mean = 100 * index.subjects.reduce((n, s) => n + all[s.id].filter(q => q[6][i] === q[5]).length / s.n, 0) / 57;
    assert.ok(mean - m.score > -0.6 && mean - m.score < 2.5, `${m.name}: ${mean} against ${m.score}`);
  });
});

test('a quiz is always 20 different questions from the right subjects', () => {
  for (const mode of [...Object.keys(c.MODES), ...index.subjects.map(s => s.id)]) for (let k = 0; k < 20; k++) {
    const p = c.pick(index, mode, `t${k}`);
    assert.equal(new Set(p.map(q => `${q.s}/${q.i}`)).size, 20, mode);
    for (const q of p) {
      const s = index.subjects.find(x => x.id === q.s);
      assert.ok(c.MODES[mode] ? c.MODES[mode][1](s) && q.i < s.v : s.id === mode && q.i < s.n);
    }
    if (mode === 'all') assert.equal(new Set(p.map(q => q.s)).size, 20);
  }
});

test('the same link gives the same quiz, and different days differ', () => {
  const ids = (m, s) => c.pick(index, m, s).map(q => `${q.s}/${q.i}`).join();
  assert.equal(ids('all', 'daily-2026-12-27'), ids('all', 'daily-2026-12-27'));
  assert.notEqual(ids('all', 'daily-2026-12-27'), ids('all', 'daily-2026-12-28'));
  for (const q of [{ mode: 'all', seed: 'daily-2026-12-27', day: '2026-12-27' }, { mode: 'stem', seed: 'ab12' }, { mode: 'nutrition', seed: 'x' }]) {
    const back = c.readLink(new URL(c.quizLink('https://x.test/', q, 16)).search, index);
    assert.deepEqual({ mode: back.mode, seed: back.seed, target: back.target }, { mode: q.mode, seed: q.seed, target: 16 });
  }
  for (const bad of ['', '?m=constructor&s=a', '?m=all&s=<img>', '?d=2026-1-1', '?m=all', '?m=nope&s=a']) assert.equal(c.readLink(bad, index), null, bad);
  assert.equal(c.readLink('?m=all&s=a&b=99', index).target, undefined);
});

test('scores never pass 100%, and the ranking matches a hand count', () => {
  const qs = c.pick(index, 'all', 'seed').map(get), perfect = qs.map(q => q.key).join('');
  assert.equal(c.count(perfect, qs), 20);
  assert.equal(c.count('', qs), 0);
  assert.equal(c.count(perfect.slice(0, 2), qs), 2);
  const table = c.standings(index.models, qs);
  for (const m of table) assert.equal(m.got, [...m.letters].filter((l, i) => l === qs[i].key).length);
  assert.ok(table.every((m, i) => !i || table[i - 1].got >= m.got));
});

test('the headline names the strongest model beaten', () => {
  const row = (id, score, got) => ({ id: c.ROSTER[id], name: `m${id}`, score, got });
  const t = [row(0, 90, 18), row(1, 80, 15), row(2, 70, 16), row(3, 60, 10)];
  assert.equal(c.verdict(19, t).kind, 'all');
  assert.deepEqual([c.verdict(16, t).kind, c.verdict(16, t).rival.name], ['beat', 'm1']);
  assert.deepEqual([c.verdict(10, t).kind, c.verdict(10, t).rival.name], ['tie', 'm3']);
  assert.equal(c.verdict(3, t).kind, 'lost');
  const weak = [...t, { id: 'other', name: 'weak', score: 30, got: 4 }]; // beating a lesser-known model still counts
  assert.deepEqual([c.verdict(5, weak).kind, c.verdict(5, weak).rival.name], ['beat', 'weak']);
  for (const id of [...c.ROSTER, ...c.FAMOUS]) assert.ok(index.models.some(m => m.id === id), id);
});

test('maths is typeset, and blanks and code are left alone', () => {
  for (const [from, to] of [
    ['x^5 + 3x^3', 'x<sup>5</sup> + 3x<sup>3</sup>'], ['10^-34', '10<sup>-34</sup>'], ['s^−2', 's<sup>−2</sup>'], ['a^nb^n', 'a<sup>n</sup>b<sup>n</sup>'],
    ['e^(-x)', 'e<sup>-x</sup>'], ['10^(10^(10))', '10<sup>10<sup>10</sup></sup>'], ['50^th', '50<sup>th</sup>'], ['Z_5[x]', 'Z<sub>5</sub>[x]'],
    ['N_1N_2', 'N<sub>1</sub>N<sub>2</sub>'], ['x_(n+1)', 'x<sub>n+1</sub>'], ['231_{10}', '231<sub>10</sub>'], ['s_nt_n', 's<sub>n</sub>t<sub>n</sub>'],
    ['log_10 5', 'log<sub>10</sub> 5'], ['K_sp', 'K<sub>sp</sub>'], ['CO_2', 'CO<sub>2</sub>'], ['sqrt(2)', '√(2)'],
    ...['heads_counter', 'coin_f1ip', 'A _____ is', 'a__________', 'her_, ', 'a ^ b', 'Ad hominem_ priori_', '&#60;b&#62;'].map(s => [s, s]),
  ]) assert.equal(c.maths(from), to);
});

test('dissent is flagged only when 15 of the 20 strongest models agree against the key', () => {
  const q = (top, rest = 'A'.repeat(57)) => c.dissent({ key: 'A', models: top.padEnd(20, 'D') + rest });
  assert.deepEqual(q('C'.repeat(15)), { letter: 'C', n: 15 });
  assert.equal(q('C'.repeat(14)), null);
  assert.equal(q('A'.repeat(20), 'C'.repeat(57)), null);
  assert.ok(index.models.every((m, i) => !i || index.models[i - 1].score >= m.score), 'models must be listed strongest first');
});

test('the numbers written into the page match the data', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), n = x => x.toLocaleString('en-CA');
  for (const s of [`${index.flawed} questions`, `${index.wrong} more`, `${n(index.subjects.reduce((t, s) => t + s.v, 0))} questions`, `${index.models.length} models`, `all ${n(index.subjects.reduce((t, s) => t + s.n, 0))} questions`, `corrected ${index.fixed} answer keys`]) assert.ok(html.includes(s), s);
});

test('era, interval and share text', () => {
  assert.equal(c.era(scores.rows, 85).name, 'GPT-4 (launch)');
  assert.equal(c.era(scores.rows, 100), null);
  assert.equal(c.era(scores.rows, c.EXPERT).name, 'o1');
  assert.deepEqual(c.interval(16, 20).map(Math.round), [58, 92]);
  assert.ok(c.interval(20, 20)[1] <= 100 && c.interval(0, 20)[0] >= 0);
  const text = c.shareText({ title: 'T', mine: 12, result: { kind: 'beat', rival: { name: 'GPT-4', got: 11 } }, marks: Array.from({ length: 20 }, (_, i) => i < 12), link: 'L' });
  assert.equal(text, `T: 12/20\nI beat GPT-4 (11/20) on the same questions.\n${'🟩'.repeat(10)}\n${'🟩'.repeat(2)}${'🟥'.repeat(8)}\nL`);
});

test('scores cover old and new models, and live rows are checked before use', () => {
  assert.ok(scores.rows.some(r => r.date < '2020') && scores.rows.some(r => r.date > '2026-09'));
  for (const r of scores.rows) assert.ok(r.name && r.score > 25 && r.score <= 100 && /^20\d\d-\d\d-\d\d$/.test(r.date), JSON.stringify(r));
  const live = (slug, value, date = '2027-01-05T00:00:00Z') => ({ modelVersionSlug: slug, modelVersionName: 'New', taskResults: [{ result: { numericResult: { value }, evaluationDate: date } }] });
  const add = rows => c.newKaggleRows({ rows }, scores).map(r => r.id);
  assert.deepEqual(add([live('new-1', 0.96), live('gpt-5-2025-08-07', 0.9), live(scores.skip[0], 0.67), live('bad', 9), live('bad2', 0.9, 'x'), {}, null]), ['new-1']);
  assert.equal(c.era(c.newKaggleRows({ rows: [live('new-1', 0.96)] }, { ...scores, rows: [] }), 90), null); // a test date is not a release date
  assert.deepEqual(c.newKaggleRows({ error: 1 }, scores), []);
});
