#!/usr/bin/env python3
"""Builds data/ for the quiz from public sources. Re-run only to change questions or models.

    pip install pyarrow
    python3 tools/build_data.py --cache /tmp/mmlu-cache            # everything
    python3 tools/build_data.py --cache /tmp/mmlu-cache --scores   # just data/scores.json

Changing the order or number of questions changes which 20 questions an existing
challenge link points to.
"""
import argparse, collections, concurrent.futures as cf, csv, datetime, glob, gzip, io, json, os, re, shutil, time
import urllib.parse, urllib.request, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HELM = 'https://storage.googleapis.com/crfm-helm-public/mmlu/benchmark_output'
REDUX = 'https://huggingface.co/datasets/edinburgh-dawg/mmlu-redux-2.0/resolve/main'
KAGGLE = 'https://www.kaggle.com/api/v1/benchmarks/open-benchmarks/mmlu/leaderboard'
EPOCH = 'https://epoch.ai/data/benchmark_data.zip'
SHARD = 50

# HELM runs left out of the head-to-head, and why.
SKIP_HELM = {
    'ai21_jamba-1.5-mini',           # one subject missing from HELM's bucket
    'mistralai_mistral-large-2402',  # 20% of outputs were not a letter, so its score measures formatting
}
# Kaggle's run of this one scores 22 points below its own non-thinking sibling: almost certainly cut-off output.
SKIP_KAGGLE = {'qwen3-235b-a22b-thinking-2507'}

# Wrong answer keys that MMLU-Redux passed or never saw. Found by reading every checked question where at least 18 of the
# 20 strongest HELM models agree on another answer. Most of those keys are defensible, so only clear errors are listed.
WRONG_KEY = {
    ('anatomy', 'Gastrulation is the process of'): 'forms mesoderm, not ectomesenchyme',
    ('business_ethics', 'The ________ perspective on sustainability resulted from growth'): 'contrasted with the environmental view, so cannot be it',
    ('computer_security', 'The sub key length at each round of DES'): '48 bits, not 56',
    ('high_school_computer_science', 'An algorithm will be used to identify the maximum value'): 'starting from the first value always works',
    ('high_school_macroeconomics', 'Which of the following are harmed by unexpectedly high rates of inflation'): 'savers, not workers with cost-of-living raises',
    ('high_school_psychology', 'Lucille suffered a stroke last week and cannot recognize'): 'face blindness is not cerebellar',
    ('jurisprudence', 'Kelsen’s theory of law is called pure theory'): 'pure means separated from ethics, sociology and history',
    ('moral_disputes', 'According to Singer, the principle of equality requires'): 'equal consideration, not differential treatment',
    ('moral_disputes', 'Critics of speech codes adopted in the 1980s'): 'freedom of speech, not of the press',
    ('professional_law', 'A woman duly executed a will under which she devised her farm to her nephew'): 'ademption defeats the nephew, so the niece takes',
    ('world_religions', 'Which is one of the most fundamental themes of Japanese culture'): 'kami, not an eternal merciful God',
    ('world_religions', 'What is the meaning ofsamyak jnana'): 'correct knowledge, not intuition',
}

# Averages for models that predate both leaderboards.
H = 'https://github.com/hendrycks/test'
G4 = 'https://arxiv.org/abs/2303.08774'
CL = 'https://www-cdn.anthropic.com/5c49cc247484cecf107c699baf29250302e5da70/claude-2-model-card.pdf'
PAPERS = [
    ('GPT-2', 'OpenAI', '2019-11-05', 32.4, H),
    ('UnifiedQA', 'Allen AI', '2020-05-02', 48.9, H),
    ('GPT-3', 'OpenAI', '2020-05-28', 43.9, H),
    ('Gopher', 'DeepMind', '2021-12-08', 60.0, H),
    ('GPT-3.5 (davinci)', 'OpenAI', '2022-03-15', 70.0, G4),
    ('Chinchilla', 'DeepMind', '2022-03-29', 67.5, H),
    ('PaLM 540B', 'Google', '2022-04-04', 69.3, 'https://arxiv.org/abs/2302.13971'),
    ('Flan-PaLM 540B', 'Google', '2022-10-20', 75.2, G4),
    ('LLaMA 65B', 'Meta', '2023-02-24', 63.4, 'https://arxiv.org/abs/2302.13971'),
    ('GPT-4 (launch)', 'OpenAI', '2023-03-14', 86.4, G4),
    ('Claude 1.3', 'Anthropic', '2023-04-18', 77.0, CL),
    ('Claude 2', 'Anthropic', '2023-07-11', 78.5, CL),
    ('Gemini 1.0 Ultra', 'Google', '2023-12-06', 83.7, 'https://arxiv.org/abs/2312.11805'),
]

NAMES = {
    'openai_gpt-3.5-turbo-0613': 'GPT-3.5 Turbo', 'openai_gpt-4-0613': 'GPT-4', 'openai_gpt-4o-2024-08-06': 'GPT-4o',
    'openai_gpt-4o-mini-2024-07-18': 'GPT-4o mini', 'openai_gpt-4-turbo-2024-04-09': 'GPT-4 Turbo',
    'anthropic_claude-3-5-sonnet-20241022': 'Claude 3.5 Sonnet', 'anthropic_claude-3-opus-20240229': 'Claude 3 Opus',
    'anthropic_claude-3-sonnet-20240229': 'Claude 3 Sonnet', 'anthropic_claude-3-haiku-20240307': 'Claude 3 Haiku',
    'anthropic_claude-3-5-haiku-20241022': 'Claude 3.5 Haiku',
    'google_gemini-1.5-pro-002': 'Gemini 1.5 Pro', 'google_gemini-1.0-pro-001': 'Gemini 1.0 Pro',
    'google_gemini-1.5-flash-002': 'Gemini 1.5 Flash', 'google_gemini-2.0-flash-exp': 'Gemini 2.0 Flash (preview)',
    'meta_llama-3.1-405b-instruct-turbo': 'Llama 3.1 405B', 'meta_llama-2-70b': 'Llama 2 70B', 'meta_llama-2-7b': 'Llama 2 7B',
    'meta_llama-3-8b': 'Llama 3 8B', 'mistralai_mistral-7b-v0.1': 'Mistral 7B', 'deepseek-ai_deepseek-v3': 'DeepSeek V3',
    'openai_gpt-3.5-turbo-0125': 'GPT-3.5 Turbo (Jan 2024)', 'openai_gpt-4-1106-preview': 'GPT-4 Turbo (Nov 2023)',
    'openai_gpt-4o-2024-05-13': 'GPT-4o (May 2024)', 'anthropic_claude-3-5-sonnet-20240620': 'Claude 3.5 Sonnet (Jun 2024)',
    'google_gemini-1.5-pro-001': 'Gemini 1.5 Pro (May 2024)', 'google_gemini-1.5-pro-preview-0409': 'Gemini 1.5 Pro (Apr 2024)',
    'google_gemini-1.5-flash-001': 'Gemini 1.5 Flash (May 2024)',
    'google_gemini-1.5-flash-preview-0514': 'Gemini 1.5 Flash (preview)',
    # Kaggle rows with a blank, misspelled or ambiguous name
    'gpt-3.5-turbo-1106': 'GPT-3.5 Turbo (Nov 2023)', 'open-mixtral-8x22b-2404': 'Mixtral 8x22B (Kaggle run)', 'deepseek-v3.1': 'DeepSeek V3.1', 'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash', 'gpt-oss-20b': 'gpt-oss-20b',
    'deepseek-r1-0528': 'DeepSeek R1', 'deepseek-v3': 'DeepSeek V3', 'o4-mini-2025-04-16': 'o4-mini',
    'o3-mini-2025-01-31': 'o3-mini', 'o1-mini-2024-09-12': 'o1-mini',
    'qwen3-235b-a22b-instruct-2507': 'Qwen3 235B', 'mistral-large-2411': 'Mistral Large (Nov 2024)',
}
# Wrong release dates in HELM's own metadata.
DATES = {
    'mistralai_mistral-small-2402': '2024-02-26', 'mistralai_mistral-large-2407': '2024-07-24',
    'openai_gpt-3.5-turbo-0125': '2024-01-25', 'openai_gpt-4o-2024-05-13': '2024-05-13', 'microsoft_phi-2': '2023-12-12',
}
ORGS = [('gemini', 'Google'), ('gemma', 'Google'), ('claude', 'Anthropic'), ('gpt', 'OpenAI'), (r'o\d', 'OpenAI'), ('grok', 'xAI'),
        ('deepseek', 'DeepSeek'), ('qwen', 'Alibaba'), ('llama', 'Meta'), ('kimi', 'Moonshot AI'),
        (r'(open-)?mi[sx]tral|ministral|codestral', 'Mistral AI')]

GROUPS = {
    'STEM': 'abstract_algebra anatomy astronomy college_biology college_chemistry college_computer_science college_mathematics '
            'college_physics computer_security conceptual_physics electrical_engineering elementary_mathematics high_school_biology '
            'high_school_chemistry high_school_computer_science high_school_mathematics high_school_physics high_school_statistics '
            'machine_learning',
    'Humanities': 'formal_logic high_school_european_history high_school_us_history high_school_world_history international_law '
                  'jurisprudence logical_fallacies moral_disputes moral_scenarios philosophy prehistory professional_law world_religions',
    'Social sciences': 'econometrics high_school_geography high_school_government_and_politics high_school_macroeconomics '
                       'high_school_microeconomics high_school_psychology human_sexuality professional_psychology public_relations '
                       'security_studies sociology us_foreign_policy',
    'Business and health': 'business_ethics clinical_knowledge college_medicine global_facts human_aging management marketing '
                           'medical_genetics miscellaneous nutrition professional_accounting professional_medicine virology',
}
GROUP = {s: g for g, v in GROUPS.items() for s in v.split()}


def get(url, path=None, tries=6):
    if path and os.path.exists(path):
        return open(path, 'rb').read()
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={'Accept-Encoding': 'gzip', 'User-Agent': 'python-urllib'})
            with urllib.request.urlopen(req, timeout=60) as f:
                b = f.read()
            if b[:2] == b'\x1f\x8b':
                b = gzip.decompress(b)
            break
        except Exception:
            if k == tries - 1:
                raise
            time.sleep(2 * (k + 1))
    if path:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + '.part', 'wb') as f:
            f.write(b)
        os.replace(path + '.part', path)
    return b


# ── text clean-up ────────────────────────────────────────────────────────────
SUP = str.maketrans('0123456789+-n', '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ')
SUB = str.maketrans('0123456789', '₀₁₂₃₄₅₆₇₈₉')
SYM = {'cdot': '·', 'times': '×', 'div': '÷', 'le': '≤', 'leq': '≤', 'ge': '≥', 'geq': '≥', 'ne': '≠', 'neq': '≠', 'in': ' ∈ ', 'infty': '∞',
       'pi': 'π', 'alpha': 'α', 'beta': 'β', 'gamma': 'γ', 'lambda': 'λ', 'mu': 'μ', 'nu': 'ν', 'sigma': 'σ', 'nabla': '∇', 'forall': '∀',
       'cup': '∪', 'circ': '°', 'star': '⋆', 'cdots': '…', 'dotsb': '…', 'ldots': '…', 'to': ' → ', 'gets': ' ← ', 'oplus': ' ⊕ ', 'sim': ' ~ ',
       'lceil': '⌈', 'rceil': '⌉', 'top': 'ᵀ', 'ell': 'ℓ', 'log': 'log', 'max': 'max', 'argmin': 'argmin ', 'left': '', 'right': '', 'big': '',
       'pm': '±'}


def wrap(s, below=False):
    s = s.strip()
    return s if re.fullmatch(('' if below else '-?') + r'[\w.πα-ω√∞]+|√?\([^()]*\)', s) else f'({s})'


def delatex(t):
    """Plain-text version of the ~100 questions that contain LaTeX. Returns None if anything is left over."""
    math = lambda m: m[1] if re.search(r'[\\^_={}]|^[^ ]{1,24}$|^[-+\d(]', m[1]) else m[0]
    if not re.search(r'\\[a-zA-Z\[\]{}%$#|!, ]|\$[^$\n]*[\\^_={}][^$\n]*\$|\$[a-zA-Z]\$', t):
        return t
    t = t.replace('~', ' ').replace('\\$', '\x00').replace('\\\\', ' ').replace('\\%', '%').replace('\\#', '#').replace('\\!', '')
    t = re.sub(r'\$\$(.+?)\$\$', r' \1 ', t, flags=re.S)
    t = re.sub(r'\$([^$]+)\$', math, t)
    t = re.sub(r'\\[\[\]]', ' ', t)
    t = re.sub(r'\\hat\{?\\?(\w+)\}?', lambda m: SYM.get(m[1], m[1]) + '\u0302', t)
    for _ in range(4):
        t = re.sub(r'\\(?:text|texttt|mathrm|mathcal)\s*\{([^{}]*)\}', r'\1', t)
        t = re.sub(r'\\overline\{?(\w+)\}?', lambda m: ''.join(c + '\u0305' for c in m[1]), t)
        t = re.sub(r'\\sqrt\s*\{([^{}]*)\}', lambda m: '√' + wrap(m[1]), t)
        t = re.sub(r'\\d?binom\s*\{([^{}]*)\}\s*\{([^{}]*)\}', r'C(\1, \2)', t)
        t = re.sub(r'\\pmod\s*\{([^{}]*)\}', r' (mod \1)', t)
        t = re.sub(r'(\d)?\\[dc]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}',
                   lambda m: (m[1] + ' ' if m[1] else '') + wrap(m[2]) + '/' + wrap(m[3], below=True), t)
        t = re.sub(r'\\[dc]?frac\s*(\d)\s*(\d)', r'\1/\2', t)
        t = re.sub(r'\^\\circ|\^\{\\circ\}', '°', t)
        t = re.sub(r'\\log_\{?(\w+)\}?\s*', r'log_\1 ', t)
        t = re.sub(r'\^\{th\}', 'th', t)
        t = re.sub(r'\^\\top', 'ᵀ', t)
        t = re.sub(r'\^\{([^{}\\]*)\}', lambda m: m[1].translate(SUP) if re.fullmatch(r'[-+\dn]+', m[1]) else f'^({m[1]})', t)
        t = re.sub(r'_\{([^{}\\]*)\}', lambda m: m[1].translate(SUB) if re.fullmatch(r'\d+', m[1]) else f'_({m[1]})', t)
    t = re.sub(r'\\([a-zA-Z]+)', lambda m: SYM.get(m[1], m[0]), t)
    t = re.sub(r'\^(\d)', lambda m: m[1].translate(SUP), t)
    t = t.replace('\\{', '{').replace('\\}', '}').replace('\\ ', ' ').replace('\\,', ' ').replace('\\|', '‖')
    if re.search(r'\\', t) or t.count('$'):
        return None
    return re.sub(r'  +', ' ', t).replace('\x00', '$')


def unscramble(t):
    """Repairs punctuation that was decoded with the wrong character set before MMLU was published."""
    t = re.sub('‚Ä.', lambda m: m[0].encode('mac_roman').decode('utf-8'), t).replace('‚', ',').replace('Â½', '½')
    t = t.replace('\x89ÛÏ', '“').replace('\x89Û\x9d', '”').replace('Â§', '§').replace('\x80¢', '•').replace('&…', '…')
    t = re.sub(r' ?\x80([\x93\x94])( ?)', lambda m: ('–' if m[1] == '\x93' else '—').join([m[2]] * 2), t)
    t = re.sub(r' ?\x80\x98(?=s\b)', '’', t).replace('\x80\x98', '‘').replace('\x80\x99', '’').replace('\x80\x83', ' ')
    return re.sub(r'\x85\.*', '…', t).replace('"\x9d', '"')


# Text that a spreadsheet or a lost symbol font damaged before MMLU was published, with what it should say.
REPAIRS = {
    '10:00 PM': '10 μm', '100 Pm': '100 μm', '2:00 AM': '2 A', '4:00 AM': '4 A', 'TRUE': 'true', 'FALSE': 'false', '#NAME?': '[The text of this option was lost]',
    'CBR – CDR 5 2.': 'CBR – CDR = 2.', 'Births 1 immigration 5 deaths 1 emigration.': 'Births + immigration = deaths + emigration.', 'Total fertility 5 3.': 'Total fertility = 3.',
}
MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()


def clean(t):
    t = REPAIRS.get(t.strip(), t)
    t = re.sub(r'^(\d|1[0-2])-([A-Z][a-z]{2})$', lambda m: f'{MONTHS.index(m[2]) + 1}/{m[1]}', t.strip())  # 3/7 saved as 7-Mar
    t = unscramble(t)
    t = t.replace('Ã©', 'é').replace('Ã§', 'e').replace('&epsiv;', 'ε').replace('<p>', '⟨p⟩')
    t = delatex(t.replace('\r\n', '\n').strip())
    return t and re.sub(r'\n{3,}', '\n\n', t).strip()


def tidy(name):
    """HELM's 'Llama 3.1 Instruct Turbo (70B)' -> 'Llama 3.1 70B'."""
    name = re.sub(r' (Instruct Turbo|Instruct|Vision)\b|\(Preview\)|\((2402|2407)\)', '', name)
    return re.sub(r'\(([^()]*\d[BMx][^()]*)\)', lambda m: m[1].replace(' 32K seqlen', ''), name).strip()


norm = lambda *a: re.sub(r'\s+', '', '|'.join(a)).lower()


# ── sources ──────────────────────────────────────────────────────────────────
def helm(cache):
    runs = json.loads(get(HELM + '/releases/v1.13.0/runs_to_run_suites.json', cache + '/helm/runs.json'))
    meta = {m['name'].replace('/', '_'): m for m in json.loads(get(HELM + '/releases/v1.13.0/schema.json', cache + '/helm/schema.json'))['models']}
    jobs = []
    for name, suite in runs.items():
        s, m = re.search(r'subject=([^,]+).*model=([^,]+)', name).groups()
        if m not in SKIP_HELM:
            jobs.append((s, m, f'{HELM}/runs/{suite}/{urllib.parse.quote(name, safe=":=,@")}'))
    fn = lambda s, m, kind: f'{cache}/helm/{kind}/{m.replace(":", "_")}__{s}.json'

    def pull(j):
        s, m, base = j
        out = {}
        for x in json.loads(get(base + '/display_predictions.json', fn(s, m, 'pred'))):
            t = x['predicted_text'].strip()
            out[x['instance_id']] = t if t in ('A', 'B', 'C', 'D') else '-'
        return s, m, out
    with cf.ThreadPoolExecutor(24) as ex:
        preds = {(s, m): p for s, m, p in ex.map(pull, jobs)}
    subjects = {}
    for s, m, base in jobs:
        if m == 'openai_gpt-4-0613':
            subjects[s] = json.loads(get(base + '/instances.json', fn(s, m, 'inst')))
    return subjects, preds, meta


def redux(cache, s):
    import pyarrow as pa, pyarrow.ipc as ipc
    b = get(f'{REDUX}/{s}/data-00000-of-00001.arrow', f'{cache}/redux/{s}.arrow')
    return {norm(r['question'], *r['choices']): r['error_type'] for r in ipc.open_stream(pa.BufferReader(b)).read_all().to_pylist()}


def write(path, obj):
    path = os.path.join(ROOT, 'data', path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))


def explanations():
    """data/why/ holds one [Haiku 5.5's answer, explanation] row per question. A third item means a stronger AI wrote the
    explanation: 1, or the right letter where MMLU's own key was wrong. They were written once and can't be downloaded
    again, so a rebuild carries them over by subject and question text."""
    out = {}
    for f in glob.glob(os.path.join(ROOT, 'data', 'why', '*.json')):
        with open(f, encoding='utf-8') as why, open(f.replace(os.sep + 'why' + os.sep, os.sep + 'q' + os.sep), encoding='utf-8') as q:
            s = os.path.basename(f).rsplit('-', 1)[0]
            out |= {(s, norm(*r[:5])): w for r, w in zip(json.load(q), json.load(why), strict=True)}
    return out


def build_questions(cache):
    subjects, preds, meta = helm(cache)
    why = explanations()
    acc = collections.defaultdict(list)
    for (s, m), p in preds.items():
        key = {i['id']: 'ABCD'[[bool(r['tags']) for r in i['references']].index(True)] for i in subjects[s]}
        assert key.keys() == p.keys(), (s, m)
        acc[m].append(sum(p[i] == key[i] for i in key) / len(key))
    models = sorted(acc, key=lambda m: (-sum(acc[m]) / 57, m))
    assert all(len(v) == 57 for v in acc.values())

    for d in ('q', 'why'):
        shutil.rmtree(os.path.join(ROOT, 'data', d), ignore_errors=True)
    index, tally = [], collections.Counter()
    for s in sorted(subjects):
        labels, seen, ok, rest = redux(cache, s), set(), [], []
        wrong = {start for subject, start in WRONG_KEY if subject == s}
        for i in subjects[s]:
            q, opts = i['input']['text'], [r['output']['text'] for r in i['references']]
            k = norm(q, *opts)
            tally['official'] += 1
            if k in seen:
                tally['duplicate'] += 1
                continue
            seen.add(k)
            label = labels.get(k)
            if label not in (None, 'ok'):
                tally['flawed'] += 1
                continue
            if len(set(opts)) < 4:
                tally['two identical options'] += 1
                continue
            if hit := {w for w in wrong if q.strip().startswith(w)}:
                wrong -= hit
                tally['wrong key'] += 1
                continue
            text = [clean(t) for t in [q, *opts]]
            if not all(text):
                tally['unreadable maths'] += 1
                continue
            ans = 'ABCD'[[bool(r['tags']) for r in i['references']].index(True)]
            (ok if label == 'ok' else rest).append([*text, ans, ''.join(preds[s, m][i['id']] for m in models)])
        assert not wrong, wrong
        qs = ok + rest  # checked questions first, so index < v means "checked by MMLU-Redux"
        whys = [why.get((s, norm(*r[:5])), ['', '']) for r in qs]
        for r, w in zip(qs, whys):
            if w[2:] not in ([], [1]):
                r[5] = w[2]
                tally['key corrected'] += 1
        for n in range(0, len(qs), SHARD):
            write(f'q/{s}-{n // SHARD}.json', qs[n:n + SHARD])
            write(f'why/{s}-{n // SHARD}.json', whys[n:n + SHARD])
        tally['no explanation'] += sum(not w[1] for w in whys)
        level = next((l for l in ('high_school', 'college', 'professional') if s.startswith(l)), '')
        index.append({'id': s, 'group': GROUP[s], 'level': 'high_school' if s.startswith('elementary') else level, 'n': len(qs), 'v': len(ok)})
        tally['kept'] += len(qs)
        tally['kept, checked'] += len(ok)
    write('index.json', {
        'shard': SHARD, 'official': tally['official'], 'flawed': tally['flawed'], 'wrong': tally['wrong key'], 'fixed': tally['key corrected'],
        'models': [{'id': m, 'name': NAMES.get(m) or tidy(meta[m]['display_name']),
                    'org': {'Qwen': 'Alibaba', 'Allen Institute for AI': 'Allen AI'}.get(o := meta[m]['creator_organization'], o),
                    'date': DATES.get(m) or meta[m]['release_date'], 'score': round(100 * sum(acc[m]) / 57, 1)} for m in models],
        'subjects': index})
    print(dict(tally), len(models), 'models')


def build_scores(cache):
    index = json.load(open(os.path.join(ROOT, 'data', 'index.json'), encoding='utf-8'))
    dates = {}
    with zipfile.ZipFile(io.BytesIO(get(EPOCH))) as z:
        for n in z.namelist():
            if n.endswith('.csv'):
                for r in csv.DictReader(io.TextIOWrapper(z.open(n), 'utf-8')):
                    v = (r.get('Model version') or '').split('/')[-1].lower()
                    if v and r.get('Release date'):
                        dates[v] = min(r['Release date'], dates.get(v, '9999'))
    rows = [{'name': n, 'org': o, 'date': d, 'score': s, 'src': 'paper', 'url': u} for n, o, d, s, u in PAPERS]
    have = set()
    for r in json.loads(get(KAGGLE))['rows']:
        slug, res = r['modelVersionSlug'], r['taskResults'][0]['result']
        have.add(slug)
        if slug in SKIP_KAGGLE:
            continue
        base = re.sub(r'-(default|\d{4})$', '', slug)
        date = next((d for v in (slug, base) for k, d in dates.items() if re.split(r'_', k)[0] == v), None)
        if not date:
            print('no release date, using evaluation date:', slug)
        rows.append({'id': slug, 'name': NAMES.get(slug) or r['modelVersionName'], 'org': next((o for p, o in ORGS if re.match(p, slug)), ''),
                     'date': date or res['evaluationDate'][:10], 'score': round(100 * res['numericResult']['value'], 1), 'src': 'kaggle'})
    for m in index['models']:
        if m['id'].split('_', 1)[1] not in have:  # Kaggle's run replaces HELM's when both tested the same version
            rows.append({'id': m['id'], 'name': m['name'], 'org': m['org'], 'date': m['date'], 'score': m['score'], 'src': 'helm'})
    rows.sort(key=lambda r: r['date'])
    write('scores.json', {'asof': datetime.date.today().isoformat(), 'skip': sorted(SKIP_KAGGLE), 'rows': rows})
    print(collections.Counter(r['src'] for r in rows))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--cache', required=True)
    p.add_argument('--scores', action='store_true')
    a = p.parse_args()
    if not a.scores:
        build_questions(a.cache)
    build_scores(a.cache)
