// App shell: routing, home, key setup, dashboards, exam prep, reports, settings drawer.
import { esc, $, $$, api, toast, fmtDate, fmtTime, icon, modeIcon, pointsChart, isNativeApp, serverBase, setServerBase } from './ui.js';
import { runSession } from './session.js';

const app = document.getElementById('app');
const drawer = document.getElementById('drawer');
const scrim = document.getElementById('scrim');

const S = {
  status: null,
  catalog: null,
  profiles: {},
  details: {},
  current: localStorage.getItem('vt.profile') || null,
  pending: null, // session launch options
  prep: null, // exam prep state
  live: null,
  lastReport: null,
};

// ---------- data ----------
async function loadStatus() { S.status = await api('/api/status'); return S.status; }
async function loadCatalog() { if (!S.catalog) S.catalog = await api('/api/catalog'); return S.catalog; }
async function loadProfiles() {
  const r = await api('/api/profiles');
  for (const p of r.profiles) S.profiles[p.id] = p;
  return S.profiles;
}
async function loadDetail(id) { S.details[id] = await api(`/api/profiles/${id}`); return S.details[id]; }
// A profile is usable with its own Groq key or with Local Mode configured.
const keyReady = (id) => Boolean(S.status?.profiles?.[id]?.ready ?? S.status?.keys?.[id]?.configured);
function setProfile(id) {
  S.current = id; localStorage.setItem('vt.profile', id);
  document.body.dataset.profile = id;
}

// ---------- router ----------
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
window.addEventListener('hashchange', render);

async function render() {
  const h = location.hash.replace(/^#/, '') || '/';
  if (S.live && h !== '/live') { S.live.destroy(); S.live = null; }
  if (isNativeApp && (!serverBase() || h === '/connect')) return viewConnect();
  try {
    if (!S.status) await Promise.all([loadStatus(), loadCatalog(), loadProfiles()]);
    const parts = h.split('/').filter(Boolean);
    if (parts[0] === 'setup') return viewSetup(parts[1]);
    if (parts[0] === 'p' && ['pro', 'abitur'].includes(parts[1])) return viewDashboard(parts[1]);
    if (parts[0] === 'prep') return viewPrep();
    if (parts[0] === 'live') return viewLive();
    if (parts[0] === 'report') return viewReport(parts[1], parts[2]);
    const anyKey = keyReady('pro') || keyReady('abitur');
    if (!anyKey && !sessionStorage.getItem('vt.skipSetup')) return viewSetup();
    return viewHome();
  } catch (e) {
    app.innerHTML = `<div class="page"><div class="card stack"><h2>Can't reach the tutor server</h2><p class="muted">${esc(e.message)}</p><p class="small">Make sure the server window (START_TUTOR.bat) is still running${isNativeApp ? ' and this phone is on the same Wi-Fi' : ''}, then reload.</p><div class="row wrap"><button class="btn primary" onclick="location.reload()">Reload</button>${isNativeApp ? '<a class="btn" href="#/connect">Change server address</a>' : ''}</div></div></div>`;
  }
}

// ---------- NATIVE APP: connect to the tutor computer ----------
function viewConnect() {
  const cur = serverBase();
  app.innerHTML = `<div class="page"><div class="setup-wrap stack">
    <div class="stack-sm"><h1 class="serif">Connect to your tutor computer</h1>
      <p class="muted">The app talks to the tutor running on your PC. Start <b>START_TUTOR.bat</b> on the PC, then type the address shown in its window or in Settings → Devices (the <span class="kbd">http://…:3210</span> one).</p></div>
    <div class="card stack-sm">
      <label class="field">Tutor server address<input class="input" id="srv" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="http://192.168.0.100:3210" value="${esc(cur)}"></label>
      <div class="row wrap"><button class="btn primary" id="srvGo">Connect</button><span class="small muted grow" id="srvMsg"></span></div>
      <p class="tiny muted">Phone and PC must be on the same Wi-Fi. Windows may ask once to allow Node.js through the firewall — click Allow.</p>
    </div>
  </div></div>`;
  const go2 = async () => {
    let v = $('#srv').value.trim();
    if (!v) return;
    if (!/^https?:\/\//i.test(v)) v = `http://${v}`;
    if (!/:\d+(\/|$)/.test(v.replace(/^https?:\/\//i, ''))) v = `${v.replace(/\/$/, '')}:3210`;
    $('#srvMsg').textContent = 'Connecting…';
    try {
      const ctrl = new AbortController(); setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(`${v.replace(/\/$/, '')}/api/health`, { signal: ctrl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setServerBase(v); S.status = null;
      location.hash = '#/'; render();
    } catch (e) { $('#srvMsg').textContent = `Can't reach ${v} (${e.message}). Check the address and that both are on the same Wi-Fi.`; }
  };
  $('#srvGo').onclick = go2;
  $('#srv').addEventListener('keydown', (e) => { if (e.key === 'Enter') go2(); });
}

function topbar({ back, title } = {}) {
  return `<div class="topbar">
    ${back ? `<button class="back" data-go="${back}">${icon.back} ${esc(title || 'Back')}</button>` : '<div class="brand"><span class="brand-dot"></span>Voice Tutor</div>'}
    <button class="icon-btn" data-settings aria-label="Settings">${icon.settings}</button>
  </div>`;
}
function bindCommon(root = app) {
  $$('[data-go]', root).forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
  $$('[data-settings]', root).forEach((b) => b.addEventListener('click', () => openDrawer(b.dataset.settings || 'profile')));
}

// ---------- HOME ----------
function viewHome() {
  document.body.dataset.profile = S.current || 'pro';
  const card = (id) => {
    const p = S.profiles[id];
    const ready = keyReady(id);
    const stats = id === 'pro'
      ? `<div class="stat"><b>${esc(p.progress.level || '—')}</b><span>Level</span></div><div class="stat"><b>Stage ${p.progress.stage}</b><span>${esc(S.catalog.curriculum[p.progress.stage - 1]?.title || '')}</span></div><div class="stat"><b>${p.progress.sessionsCompleted || 0}</b><span>Sessions</span></div>`
      : `<div class="stat"><b>${p.progress.lastPoints ?? '—'}</b><span>Last NP</span></div><div class="stat"><b>${p.progress.bestPoints ?? '—'}</b><span>Best NP</span></div><div class="stat"><b>${p.progress.sessionsCompleted || 0}</b><span>Sessions</span></div>`;
    return `<button class="card profile-card" data-p="${id}" data-open="${id}">
      <div class="art"></div>
      <span class="who">${esc(p.owner)}</span>
      <h2>${esc(p.name)}</h2>
      <p class="muted" style="position:relative;max-width:80%">${esc(p.tagline)}</p>
      <div class="stat-row" style="position:relative">${stats}</div>
      <div class="row between" style="position:relative">
        ${ready ? '<span class="badge good"><span class="dot"></span>API Ready</span>' : '<span class="badge warn"><span class="dot"></span>Add Key</span>'}
        <span class="small muted">${p.mistakeCount || 0} in Mistake Bank</span>
      </div>
    </button>`;
  };
  const missing = ['pro', 'abitur'].filter((id) => !keyReady(id));
  app.innerHTML = `<div class="page">
    ${topbar()}
    <div class="hero stack-sm"><h1>Who's practising today?</h1><p class="muted">Pick your profile. Progress, mistakes and scores stay separate for each of you.</p></div>
    ${missing.length ? `<div class="banner" style="margin-top:14px">${missing.length === 2 ? 'No API keys saved yet.' : `The ${S.profiles[missing[0]].name} profile still needs its API key.`} <a href="#/setup">Add ${missing.length === 2 ? 'keys' : 'key'} →</a></div>` : ''}
    <div class="grid-2" style="margin-top:18px">${card('pro')}${card('abitur')}</div>
    <p class="small muted" style="margin-top:22px;text-align:center">Practising on a phone or tablet? Open <a href="#" data-settings="devices">Settings → Devices</a> for the link.</p>
  </div>`;
  bindCommon();
  $$('[data-open]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.open; setProfile(id);
    if (!keyReady(id)) { toast(`Add the ${S.profiles[id].name} API key first.`); return go(`#/setup/${id}`); }
    go(`#/p/${id}`);
  }));
  $$('[data-settings="devices"]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openDrawer('devices'); }));
}

// ---------- SETUP (dual keys) ----------
function keyCardHtml(id, compact = false) {
  const k = S.status.keys[id];
  const label = id === 'pro' ? 'My Groq API Key (Pro Track)' : 'Son\'s Groq API Key (Berlin 4. PF Abitur)';
  return `<div class="card key-card ${compact ? 'flat' : ''}" data-key="${id}">
    <div class="row between"><h3>${label}</h3>${k.configured ? `<span class="badge good" data-badge><span class="dot"></span>Connected</span>` : '<span class="badge" data-badge><span class="dot"></span>Not Set</span>'}</div>
    ${k.configured ? `<p class="small muted">Saved key ends in <span class="kbd">${esc(k.hint)}</span>. Paste a new one to replace it.</p>` : ''}
    <div class="key-input"><input class="input" type="password" autocomplete="off" spellcheck="false" placeholder="Paste the free key (starts with gsk_)…" aria-label="${esc(label)}"><button class="peek" type="button" aria-label="Show key">${icon.eye}</button></div>
    <div class="row wrap"><button class="btn primary" data-save>Test &amp; Save</button>${k.configured ? '<button class="btn ghost small" data-test>Test saved key</button><button class="btn ghost small" data-remove>Remove</button>' : ''}<span class="small muted grow" data-msg></span></div>
  </div>`;
}

function bindKeyCards(root, after) {
  $$('[data-key]', root).forEach((card) => {
    const id = card.dataset.key;
    const input = $('input', card);
    const msg = $('[data-msg]', card);
    const badge = $('[data-badge]', card);
    $('.peek', card).onclick = () => { input.type = input.type === 'password' ? 'text' : 'password'; };
    const save = async (force = false) => {
      const key = input.value.trim();
      if (!key) { msg.textContent = 'Paste a key first.'; input.focus(); return; }
      msg.textContent = 'Testing with Groq…';
      $('[data-save]', card).disabled = true;
      try {
        const r = await api('/api/keys', { method: 'POST', body: { profile: id, key, force } });
        if (r.saved) {
          S.status.keys = r.keys;
          badge.className = 'badge good'; badge.innerHTML = '<span class="dot"></span>Connected';
          msg.textContent = r.valid ? 'Saved ✓' : `Saved (not verified: ${r.warning})`;
          input.value = '';
          toast(`${S.profiles[id].name} key saved`, 'good');
          await loadProfiles();
          after?.(id);
        } else {
          badge.className = 'badge bad'; badge.innerHTML = '<span class="dot"></span>Invalid';
          msg.innerHTML = `${esc(r.error)} <button class="btn ghost small" data-force>Save anyway</button>`;
          $('[data-force]', msg).onclick = () => save(true);
        }
      } catch (e) { msg.textContent = e.message; } finally { $('[data-save]', card).disabled = false; }
    };
    $('[data-save]', card).onclick = () => save(false);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(false); });
    $('[data-test]', card)?.addEventListener('click', async () => {
      msg.textContent = 'Testing…';
      const r = await api('/api/keys/test', { method: 'POST', body: { profile: id } });
      msg.textContent = r.valid ? 'Connection OK ✓' : r.error;
      badge.className = `badge ${r.valid ? 'good' : 'bad'}`; badge.innerHTML = `<span class="dot"></span>${r.valid ? 'Connected' : 'Invalid'}`;
    });
    $('[data-remove]', card)?.addEventListener('click', async () => {
      if (!confirm('Remove this key from this computer?')) return;
      const r = await api(`/api/keys/${id}`, { method: 'DELETE' });
      S.status.keys = r.keys; await loadProfiles(); after?.(id, true);
    });
  });
}

function viewSetup(focus) {
  document.body.dataset.profile = focus || 'pro';
  app.innerHTML = `<div class="page"><div class="setup-wrap stack">
    ${topbar(keyReady('pro') || keyReady('abitur') ? { back: '#/', title: 'Home' } : {})}
    <div class="stack-sm"><h1 class="serif">One step: add your API keys</h1>
      <p class="muted">Each of you uses your own <b>free</b> Groq account, so your free daily limits stay separate. Keys are stored only on the tutor computer and never sent to the browser.</p></div>
    <div class="card stack-sm">
      <div><span class="badge good"><span class="dot"></span>Free — no credit card required</span></div>
      <ol class="steps">
        <li>Open the Groq console and sign in with Google, GitHub or e-mail (free).</li>
        <li>Click <b>Create API Key</b>, give it a name (e.g. “Tutor”) and click <b>Submit</b>.</li>
        <li>Copy the key (it starts with <span class="kbd">gsk_</span>) and paste it below. One account and key per person.</li>
      </ol>
      <a class="btn dark" href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer">${icon.ext} Open console.groq.com/keys</a>
      <p class="tiny muted">Voices come from Microsoft Edge's free neural text-to-speech: no account or key needed. Never pay for anything — if a free limit is reached, wait a minute or switch on Local Mode in Settings.</p>
    </div>
    <div ${focus === 'abitur' ? 'style="order:2"' : ''}>${keyCardHtml('pro')}</div>
    <div>${keyCardHtml('abitur')}</div>
    <div class="row wrap" style="justify-content:center"><button class="btn primary" id="setupDone">Continue</button><button class="btn ghost" id="setupSkip">Skip for now</button></div>
    <p class="small muted" style="text-align:center">You can change keys anytime in Settings → API Keys. One key is enough to start — that profile works right away.</p>
  </div></div>`;
  bindCommon();
  bindKeyCards(app, () => {});
  if (focus) setTimeout(() => $(`[data-key="${focus}"] input`)?.focus(), 50);
  $('#setupDone').onclick = () => {
    if (!keyReady('pro') && !keyReady('abitur')) { toast('Add at least one key — or tap “Skip for now”.'); return; }
    if (focus && keyReady(focus)) return go(`#/p/${focus}`);
    go('#/');
  };
  $('#setupSkip').onclick = () => { sessionStorage.setItem('vt.skipSetup', '1'); go('#/'); };
}

// ---------- DASHBOARDS ----------
async function viewDashboard(id) {
  setProfile(id);
  if (!keyReady(id)) { toast(`Add the ${S.profiles[id].name} API key to start practising.`); return go(`#/setup/${id}`); }
  app.innerHTML = `<div class="page">${topbar({ back: '#/', title: 'Profiles' })}<div class="spinner"></div></div>`;
  const d = await loadDetail(id);
  return id === 'pro' ? dashPro(d) : dashAbitur(d);
}

function mistakesHtml(list, id) {
  const open = list.filter((m) => !m.mastered);
  const done = list.filter((m) => m.mastered);
  if (!list.length) return '<div class="empty">No saved mistakes yet. Correction cards from your sessions land here automatically.</div>';
  const item = (m) => `<div class="mistake" data-m="${m.id}">
      <div class="row between"><span class="badge ${m.kind === 'upgrade' ? 'good' : 'warn'}">${m.kind === 'upgrade' ? 'Upgrade' : esc((m.category || 'grammar').replace(/_/g, ' '))}</span><span class="tiny muted">${fmtDate(m.createdAt)}${m.seenAgain ? ` · seen ${m.seenAgain + 1}×` : ''}</span></div>
      <div class="wrong">${esc(m.original)}</div><div class="right">✓ ${esc(m.corrected)}</div>
      ${m.rule ? `<div class="small muted">${esc(m.rule)}</div>` : ''}
      <div class="row"><button class="btn small" data-master="${m.mastered ? 0 : 1}">${m.mastered ? 'Practise again' : `${icon.check} Mastered`}</button><button class="btn small ghost" data-del aria-label="Delete">${icon.trash}</button></div>
    </div>`;
  return `<div class="list">${open.slice(0, 30).map(item).join('')}</div>
    ${done.length ? `<details style="margin-top:10px"><summary class="small muted">Mastered (${done.length})</summary><div class="list" style="margin-top:10px">${done.slice(0, 40).map(item).join('')}</div></details>` : ''}`;
}
function bindMistakes(id) {
  $$('[data-m]').forEach((row) => {
    const mid = row.dataset.m;
    $('[data-master]', row).onclick = async (e) => {
      await api(`/api/profiles/${id}/mistakes/${mid}`, { method: 'PATCH', body: { mastered: e.currentTarget.dataset.master === '1' } });
      viewDashboard(id);
    };
    $('[data-del]', row).onclick = async () => { await api(`/api/profiles/${id}/mistakes/${mid}`, { method: 'DELETE' }); row.remove(); };
  });
}

function dashPro(d) {
  const p = d.profile; const cat = S.catalog;
  const stage = p.progress.stage;
  const modes = cat.meta.pro.modes;
  const history = d.history.filter((h) => h.report);
  app.innerHTML = `<div class="page">
    ${topbar({ back: '#/', title: 'Profiles' })}
    <div class="stack-sm"><span class="badge accent">Pro Track</span><h1 class="serif">Your journey to professional English</h1>
      <div class="row wrap">${p.progress.level ? `<span class="badge good">Level ${esc(p.progress.level)}</span>` : '<span class="badge">Level not checked yet</span>'}<span class="badge">Stage ${stage}: ${esc(cat.curriculum[stage - 1].title)}</span><span class="badge">${p.progress.minutesPracticed || 0} min practised</span></div>
      ${p.progress.habits?.length ? `<p class="small muted">Habits to improve: ${p.progress.habits.map(esc).join(' · ')}</p>` : ''}
    </div>
    ${!p.progress.placementDone ? `<div class="card tint row between wrap" style="margin-top:16px"><div class="grow"><h3>Start with a 3-minute placement check</h3><p class="small muted">5 friendly spoken questions to find your level, top 3 habits and starting stage.</p></div><button class="btn primary" data-mode="placement">Start check</button></div>` : ''}
    <div class="section-title"><h2>Practise</h2></div>
    <div class="grid-2">${modes.filter((m) => m.id !== 'placement' || p.progress.placementDone).map((m) => `<button class="mode-card" data-mode="${m.id}"><span class="mode-icon">${modeIcon(m.id)}</span><h3>${esc(m.id === 'placement' ? 'Retake Placement Check' : m.title)}</h3><p class="small muted">${esc(m.desc)}${m.id === 'drill' ? ` · ${d.mistakes.filter((x) => !x.mastered).length} items` : ''}</p></button>`).join('')}</div>
    <div id="roleplayPicker" class="card stack hidden" style="margin-top:14px">
      <div class="row between"><h3>Choose a scenario</h3><button class="btn ghost small" id="rpClose">${icon.close}</button></div>
      <div class="chips">${cat.scenarios.map((s, i) => `<button class="chip" data-sc="${s.id}" aria-pressed="${i === 0}">${esc(s.title)}</button>`).join('')}</div>
      <label class="field">…or describe your own scenario<input class="input" id="rpCustom" placeholder="e.g. Presenting our Q3 results to the Japanese partner team"></label>
      <button class="btn primary" id="rpStart">Start roleplay</button>
    </div>
    <div class="section-title"><h2>Roadmap A1 → C1</h2><span class="small muted">Tap a stage to switch</span></div>
    <div class="roadmap">${cat.curriculum.map((c) => `<button class="stage ${c.stage === stage ? 'current' : c.stage < stage ? 'done' : ''}" data-stage="${c.stage}" style="text-align:left;width:100%"><span class="num">${c.stage < stage ? '✓' : c.stage}</span><span class="stack-sm"><b>${esc(c.cefr)} · ${esc(c.title)}</b><span class="small muted">${esc(c.focus)}</span></span></button>`).join('')}</div>
    <div class="section-title"><h2>Mistake Bank</h2><span class="small muted">${d.mistakes.filter((m) => !m.mastered).length} to practise</span></div>
    ${mistakesHtml(d.mistakes, 'pro')}
    <div class="section-title"><h2>Recent scorecards</h2></div>
    ${history.length ? `<div class="list">${history.slice(0, 12).map((h) => `<button class="history-item" data-h="${h.id}"><span class="pts">${h.report.level || (h.report.fluency ?? '–')}</span><span class="grow"><b>${esc(cat.meta.pro.modes.find((m) => m.id === h.mode)?.title || h.mode)}</b><span class="small muted" style="display:block">${fmtDate(h.startedAt)} · ${h.minutes} min${h.context?.scenario ? ` · ${esc(h.context.scenario)}` : ''}</span></span><span class="small muted">${h.report.level ? 'Level' : 'Fluency'}</span></button>`).join('')}</div>` : '<div class="empty">Your session scorecards will appear here.</div>'}
  </div>`;
  bindCommon();
  bindMistakes('pro');
  const launch = (mode, extra = {}) => { S.pending = { profile: 'pro', mode, start: { mode, ...extra }, subtitle: extra.subtitle }; go('#/live'); };
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    const m = b.dataset.mode;
    if (m === 'roleplay') { $('#roleplayPicker').classList.remove('hidden'); $('#roleplayPicker').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    if (m === 'drill' && !d.mistakes.filter((x) => !x.mastered).length) toast('No saved mistakes yet — the drill will use core patterns for your stage.');
    launch(m, m === 'placement' ? { minutes: 4, subtitle: '5 questions' } : {});
  }));
  let sc = cat.scenarios[0].id;
  $$('[data-sc]').forEach((b) => b.addEventListener('click', () => { sc = b.dataset.sc; $$('[data-sc]').forEach((x) => x.setAttribute('aria-pressed', x === b)); $('#rpCustom').value = ''; }));
  $('#rpClose').onclick = () => $('#roleplayPicker').classList.add('hidden');
  $('#rpStart').onclick = () => {
    const custom = $('#rpCustom').value.trim();
    launch('roleplay', { scenarioId: sc, customScenario: custom || undefined, subtitle: custom ? 'Custom scenario' : cat.scenarios.find((s) => s.id === sc).title });
  };
  $$('[data-stage]').forEach((b) => b.addEventListener('click', async () => {
    await api('/api/profiles/pro', { method: 'PATCH', body: { progress: { stage: Number(b.dataset.stage) } } });
    toast(`Switched to Stage ${b.dataset.stage}`); await loadProfiles(); viewDashboard('pro');
  }));
  $$('[data-h]').forEach((b) => b.addEventListener('click', () => go(`#/report/pro/${b.dataset.h}`)));
}

function dashAbitur(d) {
  const p = d.profile; const cat = S.catalog; const st = p.settings;
  const exams = d.history.filter((h) => h.mode === 'mock' && h.report && typeof h.report.total === 'number' && !h.report.empty).reverse();
  const pts = exams.map((h) => ({ v: h.report.total, label: fmtDate(h.startedAt), short: new Date(h.startedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'numeric' }) }));
  const semChip = (q, key, sel) => `<button class="chip" data-sem="${key}" data-q="${q}" aria-pressed="${sel === q}">${q === 'random' ? 'Random (examiner\'s pick)' : `${q} · ${esc(cat.semesters[q].short)}`}</button>`;
  app.innerHTML = `<div class="page">
    ${topbar({ back: '#/', title: 'Profiles' })}
    <div class="stack-sm"><span class="badge accent">Berlin Abitur · 4. PF Englisch</span><h1 class="serif">Road to 15 Notenpunkte</h1>
      <div class="row wrap"><span class="badge">${p.progress.lastPoints ?? '—'} NP last mock</span><span class="badge good">${p.progress.bestPoints ?? '—'} NP best</span><span class="badge">${p.progress.minutesPracticed || 0} min trained</span></div></div>
    <div class="card" style="margin-top:16px">${pointsChart(pts)}</div>
    <div class="section-title"><h2>Semesters</h2></div>
    <div class="card stack">
      <div class="stack-sm"><b class="small">Primary semester (your focus for Part 1)</b><div class="chips">${['Q1', 'Q2', 'Q3', 'Q4'].map((q) => semChip(q, 'primarySemester', st.primarySemester)).join('')}</div>
        <p class="small muted">${esc(cat.semesters[st.primarySemester].title)} — ${esc(cat.semesters[st.primarySemester].themes.join(', '))}</p></div>
      <div class="stack-sm"><b class="small">Second semester (introduced by the examiner in Part 2)</b><div class="chips">${['random', 'Q1', 'Q2', 'Q3', 'Q4'].filter((q) => q !== st.primarySemester).map((q) => semChip(q, 'secondarySemester', st.secondarySemester)).join('')}</div></div>
      <div class="row wrap"><b class="small">Prep time</b><div class="segmented" role="group" aria-label="Preparation time">${[5, 10, 20].map((m) => `<button data-prep="${m}" aria-pressed="${st.prepMinutes === m}">${m} min${m === 20 ? ' (official)' : ''}</button>`).join('')}</div></div>
    </div>
    <div class="section-title"><h2>Train</h2></div>
    <div class="grid-3">${cat.meta.abitur.modes.map((m) => `<button class="mode-card" data-mode="${m.id}"><span class="mode-icon">${modeIcon(m.id)}</span><h3>${esc(m.title)}</h3><p class="small muted">${esc(m.desc)}</p></button>`).join('')}</div>
    <div class="section-title"><h2>Exam history</h2></div>
    ${d.history.filter((h) => h.report).length ? `<div class="list">${d.history.filter((h) => h.report).slice(0, 15).map((h) => `<button class="history-item" data-h="${h.id}"><span class="pts">${typeof h.report.total === 'number' && h.mode === 'mock' ? h.report.total : '·'}</span><span class="grow"><b>${esc(cat.meta.abitur.modes.find((m) => m.id === h.mode)?.title || h.mode)}</b><span class="small muted" style="display:block">${fmtDate(h.startedAt)} · ${h.minutes} min${h.context?.task ? ` · ${esc(h.context.task)}` : ''}</span></span><span class="small muted">${h.mode === 'mock' ? 'NP' : ''}</span></button>`).join('')}</div>` : '<div class="empty">Your mock exam reports will appear here.</div>'}
    <div class="section-title"><h2>C1/C2 Upgrade Bank</h2><span class="small muted">${d.mistakes.filter((m) => !m.mastered).length} to practise</span></div>
    ${mistakesHtml(d.mistakes, 'abitur')}
  </div>`;
  bindCommon();
  bindMistakes('abitur');
  const patch = async (settings) => { await api('/api/profiles/abitur', { method: 'PATCH', body: { settings } }); await loadProfiles(); viewDashboard('abitur'); };
  $$('[data-sem]').forEach((b) => b.addEventListener('click', () => {
    const s = { [b.dataset.sem]: b.dataset.q };
    if (b.dataset.sem === 'primarySemester' && st.secondarySemester === b.dataset.q) s.secondarySemester = 'random';
    patch(s);
  }));
  $$('[data-prep]').forEach((b) => b.addEventListener('click', () => patch({ prepMinutes: Number(b.dataset.prep) })));
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    const m = b.dataset.mode;
    if (m === 'mock') { S.prep = { semester: st.primarySemester, secondary: st.secondarySemester, minutes: st.prepMinutes }; return go('#/prep'); }
    S.pending = { profile: 'abitur', mode: m, start: { mode: m, primary: st.primarySemester, secondary: st.secondarySemester, minutes: m === 'afb2' ? 6 : 12 }, subtitle: st.primarySemester };
    go('#/live');
  }));
  $$('[data-h]').forEach((b) => b.addEventListener('click', () => go(`#/report/abitur/${b.dataset.h}`)));
}

// ---------- EXAM PREP ----------
async function viewPrep() {
  setProfile('abitur');
  if (!S.prep) return go('#/p/abitur');
  const pr = S.prep;
  app.innerHTML = `<div class="page">${topbar({ back: '#/p/abitur', title: 'Abitur' })}
    <div class="card stack" style="text-align:center"><div class="spinner"></div><p>Preparing your exam task (${esc(pr.semester)})…</p></div></div>`;
  bindCommon();
  if (!pr.task) {
    try { pr.task = (await api('/api/exam/generate', { method: 'POST', body: { profile: 'abitur', semester: pr.semester } })).task; } catch (e) { toast(e.message, 'bad'); return go('#/p/abitur'); }
    pr.remaining = pr.minutes * 60; pr.running = true; pr.notes = '';
  }
  const t = pr.task;
  app.innerHTML = `<div class="page">
    ${topbar({ back: '#/p/abitur', title: 'Abitur' })}
    <div class="row between wrap" style="margin-bottom:12px">
      <div><span class="badge accent">Vorbereitungszeit · ${pr.minutes} min</span><h1 class="serif" style="margin-top:6px">Prepare your task</h1></div>
      <div class="row"><span class="countdown" id="cd">${fmtTime(pr.remaining)}</span><button class="icon-btn" id="cdToggle" aria-label="Pause or resume">${pr.running ? '❚❚' : icon.play}</button></div>
    </div>
    <div class="grid-2">
      <div class="card task-sheet stack">
        <div><span class="tiny muted">${esc(t.semester)} · ${esc(S.catalog.semesters[t.semester]?.title || '')}${t.generatedBy === 'offline-bank' ? ' · practice bank' : ''}</span><h2 style="margin-top:4px">${esc(t.title)}</h2></div>
        <div><p class="src">${esc(t.stimulus?.type)} — ${esc(t.stimulus?.source)}</p><div class="stimulus" style="margin-top:6px">${esc(t.stimulus?.text)}</div></div>
        <div>
          <div class="afb"><b>AFB I</b><span>${esc(t.tasks?.afb1)}</span></div>
          <div class="afb"><b>AFB II</b><span>${esc(t.tasks?.afb2)}</span></div>
          <div class="afb"><b>AFB III</b><span>${esc(t.tasks?.afb3)}</span></div>
        </div>
      </div>
      <div class="card stack">
        <h3>Stichpunkte / Notes</h3>
        <p class="small muted">Bullet points only — just like your handwritten notes in the real exam. You can see them during Part 1.</p>
        <textarea class="input" id="notes" style="min-height:300px" placeholder="• Intro: source, author, topic&#10;• AFB I: main thesis…&#10;• AFB II: devices + effect…&#10;• AFB III: my position + examples…">${esc(pr.notes || '')}</textarea>
        <div class="banner good small">Part 1 (Vortrag, ~10 min): the examiner stays silent. You end it yourself with the “Start Part 2” button. Part 2 (Prüfungsgespräch, ~10 min) moves on to a second semester.</div>
      </div>
    </div>
    <div class="row wrap" style="justify-content:center;margin-top:18px">
      <button class="btn primary" id="beginExam">${icon.mic} Begin Prüfungsteil 1</button>
      <button class="btn" id="newTask">New task</button>
    </div>
  </div>`;
  bindCommon();
  const cd = $('#cd');
  $('#notes').addEventListener('input', (e) => { pr.notes = e.target.value; });
  clearInterval(pr.timer);
  pr.timer = setInterval(() => {
    if (!document.body.contains(cd)) { clearInterval(pr.timer); return; }
    if (!pr.running) return;
    pr.remaining = Math.max(0, pr.remaining - 1);
    cd.textContent = fmtTime(pr.remaining);
    cd.classList.toggle('low', pr.remaining <= 60);
    if (pr.remaining === 0) { pr.running = false; clearInterval(pr.timer); toast('Preparation time is over — begin Prüfungsteil 1.', 'good', 6000); $('#beginExam').focus(); }
  }, 1000);
  $('#cdToggle').onclick = (e) => { pr.running = !pr.running; e.currentTarget.innerHTML = pr.running ? '❚❚' : icon.play; };
  $('#newTask').onclick = () => { pr.task = null; clearInterval(pr.timer); viewPrep(); };
  $('#beginExam').onclick = () => {
    clearInterval(pr.timer);
    S.pending = { profile: 'abitur', mode: 'mock', task: t, notes: pr.notes, start: { mode: 'mock', primary: t.semester, secondary: pr.secondary, task: t, notes: pr.notes }, subtitle: t.semester };
    go('#/live');
  };
}

// ---------- LIVE ----------
function viewLive() {
  const p = S.pending;
  if (!p) return go(S.current ? `#/p/${S.current}` : '#/');
  setProfile(p.profile);
  const settings = S.profiles[p.profile].settings;
  S.live = runSession(app, {
    ...p,
    settings,
    onExit: () => { S.live = null; S.pending = null; go(`#/p/${p.profile}`); },
    onRetry: () => { S.live = null; render(); },
    onReport: async (record, saved) => {
      S.live = null; S.pending = null; S.lastReport = record;
      await loadProfiles();
      if (!saved) toast('No speech was recorded, so nothing was saved.');
      go(`#/report/${p.profile}/${record.id}`);
    },
    openSettings: (tab) => openDrawer(tab),
  });
}

// ---------- REPORTS ----------
async function viewReport(id, rid) {
  setProfile(id);
  let rec = S.lastReport?.id === rid ? S.lastReport : null;
  if (!rec) { try { rec = (await api(`/api/profiles/${id}/history/${rid}`)).record; } catch { return go(`#/p/${id}`); } }
  const r = rec.report || {};
  const actions = `<div class="row wrap" style="justify-content:center;margin-top:20px"><button class="btn primary" data-go="#/p/${id}">Back to dashboard</button></div>`;
  const correctionsHtml = rec.corrections?.length ? `<div class="section-title"><h2>Cards from this session</h2></div><div class="list">${rec.corrections.map((c) => `<div class="mistake"><div class="wrong">${esc(c.original)}</div><div class="right">✓ ${esc(c.corrected)}</div>${c.rule ? `<div class="small muted">${esc(c.rule)}</div>` : ''}</div>`).join('')}</div>` : '';
  const transcriptHtml = rec.transcript?.length ? `<details style="margin-top:18px"><summary class="small muted">Full transcript</summary><div class="stack-sm small" style="margin-top:10px">${rec.transcript.map((t) => `<p><b>${t.role === 'user' ? 'You' : 'Tutor'}:</b> ${esc(t.text)}</p>`).join('')}</div></details>` : '';
  let body = '';
  if (r.empty) body = `<div class="card stack" style="text-align:center"><h2>No speech recorded</h2><p class="muted">${esc(r.summary || r.comments?.content || 'Try again with your microphone on.')}</p></div>`;
  else if (id === 'abitur' && r.type === 'abitur') {
    const crit = (label, v, comment) => `<div class="crit"><div class="row between"><span>${label}</span><b>${v} / 15</b></div><div class="bar"><i style="width:${(v / 15) * 100}%"></i></div>${comment ? `<span class="small muted">${esc(comment)}</span>` : ''}</div>`;
    body = `
      <div class="card score-hero"><span class="badge accent">${rec.mode === 'mock' ? 'Berlin Abitur Evaluation Report' : 'Sparring evaluation'}</span>
        <div class="score-ring" style="--v:${(r.total / 15) * 100}"><div><b>${r.total}</b><span class="small muted">Notenpunkte</span></div></div>
        <p class="muted">Note ${esc(r.grade)} · ${esc(r.weighting || '')}${r.estimated ? ' · automatic estimate' : ''}</p>
        ${r.taskTitle ? `<p class="small">${esc(r.taskTitle)} · ${esc((r.semesters || []).join(' → '))}</p>` : ''}
      </div>
      <div class="grid-2" style="margin-top:14px">
        <div class="card"><h3>Inhalt / Content <span class="muted small">· ${r.contentPoints} NP</span></h3>
          ${crit('AFB I — Reproduction', r.content.afb1)}${crit('AFB II — Analysis', r.content.afb2)}${crit('AFB III — Evaluation & transfer', r.content.afb3)}
          ${r.comments?.content ? `<p class="small muted" style="margin-top:8px">${esc(r.comments.content)}</p>` : ''}</div>
        <div class="card"><h3>Sprache / Language <span class="muted small">· ${r.languagePoints} NP</span></h3>
          ${crit('Kommunikative Textgestaltung', r.language.fluency, r.comments?.fluency)}
          ${crit('Ausdrucksvermögen', r.language.vocabulary, r.comments?.vocabulary)}
          ${crit('Sprachrichtigkeit', r.language.accuracy, r.comments?.accuracy)}
          ${crit('Aussprache & Intonation', r.language.pronunciation, r.comments?.pronunciation)}</div>
      </div>
      ${r.strengths?.length ? `<div class="card" style="margin-top:14px"><h3>Strengths</h3><ul class="small">${r.strengths.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}
      <div class="card stack" style="margin-top:14px"><h3>How to go from ${r.total} → 15 Notenpunkte</h3>
        <ol class="small">${(r.actions || []).map((a) => `<li style="margin-bottom:6px">${esc(a)}</li>`).join('')}</ol>
        ${r.rewrites?.length ? `<h3>Your 3 weakest sentences — rewritten</h3><div class="list">${r.rewrites.map((w) => `<div class="rewrite"><span class="from">“${esc(w.original)}”</span><span class="to">→ “${esc(w.improved)}”</span>${w.why ? `<span class="small muted">${esc(w.why)}</span>` : ''}</div>`).join('')}</div>` : ''}
      </div>`;
  } else {
    const ring = (label, v) => `<div class="card score-hero flat"><div class="score-ring" style="--v:${v}"><div><b>${v}</b><span class="small muted">/ 100</span></div></div><b>${label}</b></div>`;
    body = `
      ${rec.mode === 'placement' && r.level ? `<div class="card tint stack" style="text-align:center"><span class="badge accent" style="justify-self:center">Placement result</span><h1 class="serif">Level ${esc(r.level)}</h1><p>Your starting stage: <b>Stage ${r.suggestedStage}</b> — ${esc(S.catalog.curriculum[(r.suggestedStage || 1) - 1].title)}</p>${r.habits?.length ? `<p class="small muted">Top 3 habits to improve: ${r.habits.map(esc).join(' · ')}</p>` : ''}</div>` : ''}
      <div class="grid-2" style="margin-top:14px">${ring('Fluency', r.fluency ?? 0)}${ring('Grammar accuracy', r.grammar ?? 0)}</div>
      ${r.summary ? `<div class="card" style="margin-top:14px"><p>${esc(r.summary)}</p>${r.strengths?.length ? `<ul class="small muted">${r.strengths.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}</div>` : ''}
      ${r.upgrades?.length ? `<div class="section-title"><h2>Professional vocabulary upgrades</h2></div><div class="list">${r.upgrades.map((u) => `<div class="rewrite"><span class="from">“${esc(u.original)}”</span><span class="to">→ “${esc(u.improved)}”</span>${u.why ? `<span class="small muted">${esc(u.why)}</span>` : ''}</div>`).join('')}</div>` : ''}
      ${r.nextLesson ? `<div class="card tint" style="margin-top:14px"><b>Next recommended lesson</b><p class="small" style="margin-top:4px">${esc(r.nextLesson)}</p>${r.stageReady ? '<p class="small" style="margin-top:6px">🎉 You look ready for the next stage — switch it on your roadmap.</p>' : ''}</div>` : ''}`;
  }
  app.innerHTML = `<div class="page">${topbar({ back: `#/p/${id}`, title: 'Dashboard' })}
    <p class="small muted" style="margin-bottom:10px">${fmtDate(rec.startedAt)} · ${rec.minutes} min</p>
    ${body}${correctionsHtml}${transcriptHtml}${actions}</div>`;
  bindCommon();
}

// ---------- SETTINGS DRAWER ----------
let drawerTab = 'profile';
async function openDrawer(tab = 'profile') {
  drawerTab = tab;
  drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); scrim.hidden = false;
  await renderDrawer();
}
function closeDrawer() { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); scrim.hidden = true; }
scrim.addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawer.classList.contains('open')) closeDrawer(); });

async function renderDrawer() {
  const pid = S.current || 'pro';
  drawer.dataset.profile = pid;
  const tabs = `<div class="segmented tabs" role="tablist">${[['profile', 'Preferences'], ['keys', 'API Keys'], ['devices', 'Devices']].map(([k, l]) => `<button data-tab="${k}" aria-pressed="${drawerTab === k}">${l}</button>`).join('')}</div>`;
  drawer.innerHTML = `<div class="row between"><h2>Settings</h2><button class="icon-btn" id="dClose" aria-label="Close settings">${icon.close}</button></div>${tabs}<div id="dBody"><div class="spinner"></div></div>`;
  $('#dClose', drawer).onclick = closeDrawer;
  $$('[data-tab]', drawer).forEach((b) => b.addEventListener('click', () => { drawerTab = b.dataset.tab; renderDrawer(); }));
  const body = $('#dBody', drawer);
  if (drawerTab === 'keys') {
    await loadStatus();
    body.innerHTML = `<div class="stack"><p class="small muted">Each profile uses its own free Groq account (no credit card). Keys stay in the <span class="kbd">.env</span> file on the tutor computer.</p>
      <a class="btn small" href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer">${icon.ext} console.groq.com/keys</a>
      ${keyCardHtml('pro', true)}${keyCardHtml('abitur', true)}</div>`;
    bindKeyCards(body, () => { renderDrawer(); });
    return;
  }
  if (drawerTab === 'devices') {
    const net = (await api('/api/network'));
    const real = net.lan.filter((l) => !l.virtual);
    const lan = (real.length ? real : net.lan).slice(0, 3);
    body.innerHTML = `<div class="stack">
      <div class="stack-sm"><h3>${icon.phone} Use it on a phone or tablet</h3>
      <p class="small muted">Connect the device to the same Wi-Fi, then open:</p>
      ${lan.length ? lan.map((l) => `<div class="link-row"><span class="kbd">${esc(l.https || l.http)}</span><button class="btn small" data-copy="${esc(l.https || l.http)}">Copy</button></div>`).join('') : '<p class="small">No network connection found.</p>'}
      ${net.httpsEnabled ? '<p class="small">The first time, the browser warns about the private certificate. That\'s expected for this home app: tap <b>Show details → visit this website</b> (iPhone/iPad) or <b>Advanced → Proceed</b> (Android/Chrome).</p>' : '<div class="banner small">HTTPS is off, so phones/tablets will block the microphone. Start the app with START_TUTOR.bat (HTTPS is on there) or set HTTPS=true.</div>'}
      </div>
      <div class="stack-sm"><h3>${icon.phone} Android / iPhone app</h3><p class="small muted">${isNativeApp ? `Connected to <span class="kbd">${esc(serverBase())}</span>. <a href="#/connect">Change</a>` : `In the app, enter <span class="kbd">${esc((lan[0]?.http) || net.localUrl)}</span> as the tutor server address.`}</p></div>
      <div class="stack-sm"><h3>On this computer</h3><div class="link-row"><span class="kbd">${esc(net.localUrl)}</span></div></div>
      <div class="stack-sm"><h3>Practise at the same time</h3><p class="small muted">You and your son can each run a session at the same time on different devices. Each profile uses its own key, quota and progress.</p></div>
      <div class="stack-sm"><h3>Outside your home Wi-Fi</h3><p class="small muted">Optional: install Tailscale on the computer and phone, then open the computer's Tailscale address with the HTTPS port shown above (or run <span class="kbd">tailscale serve ${net.httpsEnabled ? net.httpsLocalUrl?.split(':').pop() : '3210'}</span> for a trusted certificate).</p></div>
    </div>`;
    $$('[data-copy]', body).forEach((b) => b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Link copied'); } catch { toast(b.dataset.copy); } }));
    return;
  }
  // preferences
  const p = S.profiles[pid];
  const st = p.settings;
  body.innerHTML = `<div class="stack">
    <div class="segmented" role="group" aria-label="Profile">${['pro', 'abitur'].map((id) => `<button data-pp="${id}" aria-pressed="${id === pid}">${esc(S.profiles[id].name)}</button>`).join('')}</div>
    <div class="card flat stack">
      <label class="field">Tutor model (LLM)<select class="input" id="pModel"><option>${esc(st.model)}</option></select></label>
      <label class="field">Voice<div class="row"><select class="input grow" id="pVoice"><option>${esc(st.voice)}</option></select><button class="btn small" id="pPreview">${icon.play} Preview</button></div></label>
      <div class="stack-sm"><b class="small">Voice engine</b><div class="segmented">${[['edge', 'Neural (Edge, free)'], ['browser', 'Device voice (offline)']].map(([v, l]) => `<button data-tts="${v}" aria-pressed="${st.ttsEngine === v}">${l}</button>`).join('')}</div><span class="tiny muted">If the neural voice is ever unavailable, the device voice takes over automatically.</span></div>
      <div class="stack-sm"><b class="small">Turn-taking patience</b><div class="segmented">${[['low', 'Patient'], ['medium', 'Normal'], ['high', 'Quick']].map(([v, l]) => `<button data-eager="${v}" aria-pressed="${st.eagerness === v}">${l}</button>`).join('')}</div><span class="tiny muted">Patient = waits longest after you pause, so thinking pauses don't get cut off.</span></div>
      <div class="stack-sm"><b class="small">Microphone sensitivity</b><div class="segmented">${[['low', 'Low (noisy room)'], ['medium', 'Medium'], ['high', 'High (quiet voice)']].map(([v, l]) => `<button data-sens="${v}" aria-pressed="${st.micSensitivity === v}">${l}</button>`).join('')}</div></div>
    </div>
    <div class="card flat stack-sm">
      <div class="setting-row"><span><b>Local / Custom OpenAI server</b><span class="small muted" style="display:block">Unlimited $0 mode: use your own LLM server (llama.cpp, LM Studio, Ollama…) for this profile</span></span><label class="switch"><input type="checkbox" id="lEnabled" ${st.localEnabled ? 'checked' : ''}><span></span></label></div>
      <div class="stack-sm ${st.localEnabled ? '' : 'hidden'}" id="lFields">
        <label class="field">Base URL<input class="input" id="lBase" value="${esc(st.localBaseUrl || '')}" placeholder="http://localhost:8080/v1" spellcheck="false"></label>
        <label class="field">Model name<input class="input" id="lModel" value="${esc(st.localModel || '')}" placeholder="e.g. llama3.1:8b" spellcheck="false" list="lModels"><datalist id="lModels"></datalist></label>
        <label class="field">API key (optional)<input class="input" id="lKey" type="password" autocomplete="off" placeholder="${S.status?.keys?.[pid]?.localKey ? 'saved — type to replace' : 'leave empty if none'}"></label>
        <div class="segmented">${[['groq', 'Speech-to-text: Groq Whisper'], ['browser', 'Speech-to-text: Browser']].map(([v, l]) => `<button data-lstt="${v}" aria-pressed="${st.localStt === v}">${l}</button>`).join('')}</div>
        <span class="tiny muted">Without a Groq key, the browser's own speech recognition is used (works best in Chrome/Edge).</span>
        <div class="row wrap"><button class="btn small primary" id="lSave">Test &amp; Save</button><span class="small muted grow" id="lMsg"></span></div>
      </div>
    </div>
    <div class="card flat">
      <div class="setting-row"><span><b>German hints</b><span class="small muted" style="display:block">Allow the “Help in German” rescue button</span></span><label class="switch"><input type="checkbox" data-bool="germanHints" ${st.germanHints ? 'checked' : ''}><span></span></label></div>
      <div class="setting-row"><span><b>Captions on by default</b></span><label class="switch"><input type="checkbox" data-bool="captions" ${st.captions ? 'checked' : ''}><span></span></label></div>
      <div class="setting-row"><span><b>Push-to-talk by default</b><span class="small muted" style="display:block">For noisy rooms: hold the mic to speak</span></span><label class="switch"><input type="checkbox" data-bool="pushToTalk" ${st.pushToTalk ? 'checked' : ''}><span></span></label></div>
      <div class="setting-row"><span><b>Session length</b></span><select class="input" id="pMinutes" style="width:auto">${[5, 10, 15, 20, 30].map((m) => `<option value="${m}" ${st.sessionMinutes === m ? 'selected' : ''}>${m} min</option>`).join('')}</select></div>
    </div>
    ${!keyReady(pid) ? `<div class="banner">This profile has no free Groq key yet. <a href="#" id="toKeys">Add it →</a></div>` : ''}
  </div>`;
  const save = async (settings) => {
    try { const r = await api(`/api/profiles/${pid}`, { method: 'PATCH', body: { settings } }); S.profiles[pid].settings = r.profile.settings; toast('Saved'); } catch (e) { toast(e.message, 'bad'); }
  };
  $$('[data-pp]', body).forEach((b) => b.addEventListener('click', () => { setProfile(b.dataset.pp); renderDrawer(); }));
  $$('[data-tts]', body).forEach((b) => b.addEventListener('click', () => { $$('[data-tts]', body).forEach((x) => x.setAttribute('aria-pressed', x === b)); save({ ttsEngine: b.dataset.tts }); }));
  $$('[data-sens]', body).forEach((b) => b.addEventListener('click', () => { $$('[data-sens]', body).forEach((x) => x.setAttribute('aria-pressed', x === b)); save({ micSensitivity: b.dataset.sens }); }));
  $$('[data-lstt]', body).forEach((b) => b.addEventListener('click', () => { $$('[data-lstt]', body).forEach((x) => x.setAttribute('aria-pressed', x === b)); save({ localStt: b.dataset.lstt }); }));
  $('#lEnabled', body).onchange = async (e) => {
    $('#lFields', body).classList.toggle('hidden', !e.target.checked);
    if (!e.target.checked) { await save({ localEnabled: false }); await loadStatus(); }
  };
  $('#lSave', body).onclick = async () => {
    const msg = $('#lMsg', body);
    const baseUrl = $('#lBase', body).value.trim(); const model = $('#lModel', body).value.trim(); const key = $('#lKey', body).value.trim();
    msg.textContent = 'Testing…';
    try {
      const t = await api('/api/local/test', { method: 'POST', body: { profile: pid, baseUrl, key } });
      if (t.models?.length) $('#lModels', body).innerHTML = t.models.map((m) => `<option value="${esc(m)}">`).join('');
      if (key) await api('/api/local/key', { method: 'POST', body: { profile: pid, key } });
      await save({ localEnabled: true, localBaseUrl: baseUrl, localModel: model || t.models?.[0] || '' });
      if (!model && t.models?.[0]) $('#lModel', body).value = t.models[0];
      await loadStatus();
      msg.textContent = t.valid ? `Connected ✓ ${t.models?.length ? `(${t.models.length} models)` : ''}` : `Saved, but not reachable right now: ${t.error}`;
    } catch (e) { msg.textContent = e.message; }
  };
  $$('[data-eager]', body).forEach((b) => b.addEventListener('click', () => { $$('[data-eager]', body).forEach((x) => x.setAttribute('aria-pressed', x === b)); save({ eagerness: b.dataset.eager }); }));
  $$('[data-bool]', body).forEach((c) => c.addEventListener('change', () => save({ [c.dataset.bool]: c.checked })));
  $('#pMinutes', body).onchange = (e) => save({ sessionMinutes: Number(e.target.value) });
  $('#toKeys', body)?.addEventListener('click', (e) => { e.preventDefault(); drawerTab = 'keys'; renderDrawer(); });
  // async lists
  api(`/api/models?profile=${pid}`).then((r) => {
    const sel = $('#pModel', body); if (!sel) return;
    const ids = r.models.map((m) => m.id);
    if (!ids.includes(st.model)) r.models.unshift({ id: st.model, label: st.model });
    sel.innerHTML = r.models.map((m) => `<option value="${esc(m.id)}" ${m.id === st.model ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
    sel.onchange = () => save({ model: sel.value });
  }).catch(() => {});
  api(`/api/voices?profile=${pid}`).then((r) => {
    const sel = $('#pVoice', body); if (!sel) return;
    const voices = r.voices.slice();
    if (!voices.some((v) => v.id === st.voice)) voices.unshift({ id: st.voice, label: st.voice });
    sel.innerHTML = voices.map((v) => `<option value="${esc(v.id)}" ${v.id === st.voice ? 'selected' : ''}>${esc(v.label)}</option>`).join('');
    sel.onchange = () => save({ voice: sel.value });
  }).catch(() => {});
  $('#pPreview', body).onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const v = $('#pVoice', body).value;
      const r = await api(`/api/voices/preview?profile=${pid}&voice=${encodeURIComponent(v)}`);
      const a = new Audio(`data:${r.mime};base64,${r.audio}`); await a.play();
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  };
}

// ---------- boot ----------
document.body.dataset.profile = S.current || 'pro';
render();
