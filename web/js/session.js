// Live voice session view: orb, transcript, correction cards, control bar, exam phases.
import { Mic, Player, BrowserSTT, b64FromBuffer, micErrorMessage } from './audio.js';
import { Orb } from './orb.js';
import { esc, $, icon, fmtTime, toast, wsUrl } from './ui.js';
import { diffWords } from '../shared/corrections.js';

const MODE_TITLES = {
  coach: 'Guided Daily Coach', roleplay: 'Workplace Roleplay', drill: 'Smart Drill', placement: 'Placement Check',
  mock: '4. PF Mock Exam', sparring: 'Colloquium Sparring', afb2: 'AFB II Rhetoric Drill',
};

/**
 * opts: { profile, mode, settings, start: {...client.start payload}, task?, notes?, onExit(), onReport(record), openSettings() }
 */
export function runSession(root, opts) {
  const { profile, mode, settings } = opts;
  const isMock = mode === 'mock';
  let phase = isMock ? 'part1' : 'live';
  let ws = null; let mic = null; let player = null; let orb = null; let stt = null;
  let sttMode = 'groq'; let ttsMode = 'edge';
  let currentTurn = -1; let turnDone = true; let clipSeq = 0;
  let state = 'connecting';
  let readyAt = 0; let phaseAt = 0;
  let timer = null;
  let ended = false; let reported = false;
  let captions = settings.captions !== false;
  let ptt = Boolean(settings.pushToTalk);
  let micOn = true;
  let greetingGuard = true; let firstResponseDone = false;
  let timeUpSent = false;
  const sessionMinutes = isMock ? 10 : (Number(opts.start?.minutes) || settings.sessionMinutes || 10);
  const bubbles = new Map(); // id -> element

  root.innerHTML = `
  <div class="session ${isMock ? 'exam' : ''}" data-profile="${profile}">
    <div class="s-top">
      <button class="icon-btn" id="sBack" aria-label="Leave session">${icon.back}</button>
      <div class="s-title"><b>${esc(MODE_TITLES[mode] || 'Session')}${opts.subtitle ? ` · ${esc(opts.subtitle)}` : ''}</b><span id="sClock">Connecting…</span></div>
      <button class="icon-btn" id="sSettings" aria-label="Settings">${icon.settings}</button>
    </div>
    <div class="orb-wrap"><canvas id="orb" aria-hidden="true"></canvas><div class="state-label" id="sState">Connecting…</div></div>
    <div class="s-body ${isMock ? 'with-notes' : ''}" id="sBody">
      <div class="transcript ${captions ? '' : 'cc-off'}" id="transcript" aria-label="Conversation transcript"></div>
      ${isMock ? `<div class="notes-panel" id="notesPanel">
        <div class="row between"><h3>Your notes</h3><button class="btn small ghost" id="hideNotes">Hide</button></div>
        <textarea class="input" id="examNotes" style="min-height:40vh;margin-top:8px" placeholder="Stichpunkte…">${esc(opts.notes || '')}</textarea>
        ${opts.task ? `<details style="margin-top:10px"><summary class="small muted">Task sheet</summary><div class="small" style="margin-top:6px"><b>${esc(opts.task.title)}</b><p style="margin-top:6px;white-space:pre-wrap">${esc(opts.task.stimulus?.text || '')}</p><p class="tiny muted" style="margin-top:6px">AFB I: ${esc(opts.task.tasks?.afb1)}<br>AFB II: ${esc(opts.task.tasks?.afb2)}<br>AFB III: ${esc(opts.task.tasks?.afb3)}</p></div></details>` : ''}
      </div>` : ''}
    </div>
    <div class="correction-dock" id="dock"></div>
    <div class="controls">
      ${isMock ? `<div class="phase-bar"><span class="phase-pill done">Prep</span><span class="phase-pill on" id="pp1">Part 1 · Vortrag</span><span class="phase-pill" id="pp2">Part 2 · Prüfungsgespräch</span></div>` : ''}
      <div class="sub-controls" id="subControls">
        ${isMock ? '<button class="btn primary" id="toPart2">I\'m finished with Part 1 — Start Part 2</button><button class="btn small" id="showNotes">Notes</button>' : ''}
        ${!isMock && mode !== 'placement' ? `<button class="btn small" id="germanHelp">${icon.help} Help in German</button>` : ''}
        <button class="btn small" id="pttToggle" aria-pressed="${ptt}">${ptt ? 'Push-to-talk: on' : 'Hands-free'}</button>
        <button class="btn small ghost" id="typeBtn" aria-label="Type a message">${icon.keyboard}</button>
      </div>
      <form class="row hidden" id="typeForm"><input class="input grow" id="typeInput" placeholder="Type instead of speaking…" autocomplete="off"><button class="btn primary small">Send</button></form>
      <div class="control-row">
        <button class="icon-btn" id="spk" aria-label="Mute tutor voice">${icon.speaker}</button>
        <button class="icon-btn ${captions ? 'active' : ''}" id="cc" aria-label="Toggle captions" aria-pressed="${captions}">${icon.cc}</button>
        <button class="mic-btn live" id="micBtn" aria-label="Microphone"><span class="ring"></span>${icon.mic}</button>
        <button class="icon-btn end" id="endBtn" aria-label="End session">${icon.end}</button>
        <span style="width:44px"></span>
      </div>
    </div>
    <div class="overlay" id="overlay"><div class="card stack"><div class="spinner"></div><p id="overlayText">Starting your microphone…</p></div></div>
  </div>`;

  const el = {
    clock: $('#sClock', root), state: $('#sState', root), transcript: $('#transcript', root), dock: $('#dock', root),
    overlay: $('#overlay', root), overlayText: $('#overlayText', root), micBtn: $('#micBtn', root), spk: $('#spk', root), cc: $('#cc', root),
    body: $('#sBody', root),
  };

  // ---------- helpers ----------
  const setState = (s) => {
    state = s;
    const labels = { connecting: 'Connecting…', idle: 'Ready', listening: phase === 'part1' ? 'Listening — the examiner stays silent' : 'Listening…', thinking: 'Thinking…', speaking: 'Speaking', muted: 'Microphone off', ptt: 'Hold the mic to talk' };
    el.state.textContent = labels[s] || s;
    orb?.setState(s === 'muted' || s === 'ptt' ? 'idle' : s === 'connecting' ? 'thinking' : s);
  };
  const showOverlay = (html) => { el.overlay.classList.remove('hidden'); el.overlay.querySelector('.card').innerHTML = html; };
  const hideOverlay = () => el.overlay.classList.add('hidden');
  const sendWs = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
  let pinned = true;
  const scrollDown = () => { if (pinned) el.transcript.scrollTop = el.transcript.scrollHeight; };
  el.transcript.addEventListener('scroll', () => {
    pinned = el.transcript.scrollHeight - el.transcript.scrollTop - el.transcript.clientHeight < 60;
  });
  // Keep the newest line visible when a correction card or the keyboard resizes the transcript.
  if (window.ResizeObserver) new ResizeObserver(() => scrollDown()).observe(el.transcript);

  function bubble(id, role, text, pending = false) {
    let b = bubbles.get(id);
    if (!b) {
      b = document.createElement('div');
      b.className = `bubble ${role}`;
      b.innerHTML = `<span class="who">${role === 'user' ? 'You' : role === 'tutor' ? (profile === 'abitur' && (isMock || mode === 'sparring') ? 'Examiner' : 'Tutor') : ''}</span><span class="t"></span>`;
      el.transcript.appendChild(b);
      bubbles.set(id, b);
    }
    b.classList.toggle('pending', pending);
    b.querySelector('.t').textContent = text;
    scrollDown();
    return b;
  }
  function systemNote(text) {
    const b = document.createElement('div');
    b.className = 'bubble system'; b.textContent = text;
    el.transcript.appendChild(b); scrollDown();
  }

  function showCorrection(c) {
    const d = diffWords(c.original, c.corrected);
    const wrongSet = new Set((c.wrongWords || []).map((w) => w.toLowerCase()));
    const fixedSet = new Set((c.fixedWords || []).map((w) => w.toLowerCase()));
    const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
    const orig = d.original.map((x) => (x.changed || wrongSet.has(norm(x.w)) ? `<span class="x">${esc(x.w)}</span>` : esc(x.w))).join(' ');
    const fix = d.corrected.map((x) => (x.changed || fixedSet.has(norm(x.w)) ? `<mark>${esc(x.w)}</mark>` : esc(x.w))).join(' ');
    const card = document.createElement('div');
    card.className = `correction ${c.kind === 'upgrade' ? 'upgrade' : ''}`;
    card.setAttribute('role', 'status');
    card.innerHTML = `
      <div class="c-head"><span>${c.kind === 'upgrade' ? '✦ Upgrade your phrasing' : '✎ A little improvement'}</span><span class="tiny muted">${esc((c.category || '').replace(/_/g, ' '))}</span></div>
      <div class="c-orig">${orig}</div>
      <div class="c-fix"><span class="ok">✓</span><span>${fix}</span></div>
      ${c.rule ? `<div class="c-rule">${esc(c.rule)}</div>` : ''}
      <div class="row between"><span class="tiny muted">Saved to your Mistake Bank</span><button class="btn small dark">Got it</button></div>`;
    const dismiss = () => { card.classList.add('leaving'); setTimeout(() => card.remove(), 260); };
    card.querySelector('button').onclick = dismiss;
    el.dock.appendChild(card);
    while (el.dock.children.length > 2) el.dock.firstElementChild.remove();
    setTimeout(() => card.isConnected && dismiss(), 25000);
  }

  function updateMicUi() {
    const live = !ptt && micOn;
    el.micBtn.classList.toggle('off', !live && !ptt);
    el.micBtn.classList.toggle('live', live);
    el.micBtn.innerHTML = `<span class="ring"></span>${(!ptt && !micOn) ? icon.micOff : icon.mic}`;
    el.micBtn.setAttribute('aria-label', ptt ? 'Hold to talk' : micOn ? 'Turn microphone off' : 'Turn microphone on');
    if (mic) { mic.manual = ptt; mic.keepManual = ptt; mic.enabled = ptt ? false : (micOn && !greetingGuard); }
    if (stt) { if (micOn && !ptt) stt.start(); else stt.stop(); }
    if (state !== 'speaking' && state !== 'thinking') setState(ptt ? 'ptt' : micOn ? 'listening' : 'muted');
  }

  function tick() {
    if (!readyAt) return;
    const now = Date.now();
    if (isMock) {
      const secs = (now - phaseAt) / 1000;
      el.clock.textContent = `${phase === 'part1' ? 'Part 1 · Vortrag' : 'Part 2 · Prüfungsgespräch'} · ${fmtTime(secs)} of 10:00`;
      if (phase === 'part1' && secs >= 600 && !timeUpSent) { timeUpSent = true; toast('About 10 minutes — round off your presentation, then start Part 2.', '', 6000); }
      if (phase === 'part2' && secs >= 600 && !timeUpSent) { timeUpSent = true; sendWs({ type: 'client.time_up' }); systemNote('Time is up — the examiner will close the exam. Then tap End to get your report.'); }
    } else {
      const secs = (now - readyAt) / 1000;
      el.clock.textContent = `Connected · ${fmtTime(secs)} of ${sessionMinutes} min`;
      if (secs >= sessionMinutes * 60 && !timeUpSent) { timeUpSent = true; sendWs({ type: 'client.time_up' }); }
    }
  }

  // ---------- server events ----------
  function releaseGreeting() {
    if (!greetingGuard) return;
    greetingGuard = false;
    updateMicUi();
  }

  function onEvent(ev) {
    switch (ev.type) {
      case 'tutor.status':
        if (ev.state === 'ready') {
          sttMode = ev.stt || 'groq'; ttsMode = ev.tts || 'edge';
          hideOverlay(); readyAt = Date.now(); phaseAt = readyAt;
          timer = setInterval(tick, 500); tick();
          setState(isMock ? 'listening' : 'thinking');
          startListening();
          if (ttsMode === 'browser') toast('Using your device\'s built-in voice (neural voice unavailable).', '', 4000);
          // Never keep the mic muted for long, even if the greeting audio fails.
          setTimeout(releaseGreeting, isMock ? 9000 : 12000);
        }
        if (ev.state === 'evaluating') showOverlay('<div class="spinner"></div><h3>Preparing your feedback…</h3><p class="muted small">Your tutor is reviewing the whole session.</p>');
        break;
      case 'tutor.error':
        fatal(ev.message || 'Something went wrong.', ev.code);
        break;
      case 'tutor.notice':
        toast(ev.message, ev.level || '', 6000);
        if (state === 'thinking') idleHandler();
        break;
      case 'tutor.phase':
        if (ev.phase === 'part1') {
          systemNote('Part 1 — Vortrag. Present your task now. The examiner will not interrupt. Tap “Start Part 2” when you are finished.');
        }
        if (ev.phase === 'part2') {
          phase = 'part2'; phaseAt = Date.now(); timeUpSent = false;
          if (mic) mic.monologue = false;
          $('#pp1', root)?.classList.replace('on', 'done');
          $('#pp2', root)?.classList.add('on');
          $('#toPart2', root)?.remove();
          systemNote('Part 2 — Prüfungsgespräch. The examiner will now ask you questions.');
          setState('thinking');
        }
        break;
      case 'tutor.correction':
        showCorrection(ev.correction);
        break;
      case 'tutor.report':
        reported = true;
        cleanup();
        opts.onReport(ev.record, ev.saved);
        break;
      case 'tutor.user_transcript': {
        const id = ev.clientId ? `u-${ev.clientId}` : `u-s${Date.now()}`;
        if (!ev.text) { bubbles.get(id)?.remove(); bubbles.delete(id); if (state === 'thinking' && turnDone) idleHandler(); break; }
        bubble(id, 'user', ev.text, false);
        break;
      }
      case 'tutor.thinking':
        currentTurn = ev.turnId; turnDone = false;
        if (phase !== 'part1') setState('thinking');
        break;
      case 'tutor.reply':
        currentTurn = ev.turnId; turnDone = false;
        bubble(`a-${ev.turnId}`, 'tutor', ev.text, false);
        break;
      case 'tutor.audio':
        if (ev.turnId !== currentTurn || !player) break;
        player.enqueueMp3(ev.mp3);
        if (mic) mic.echoGuard = true;
        setState('speaking');
        break;
      case 'tutor.tts_fallback':
        if (ev.turnId !== currentTurn || !player) break;
        if (player.speakText(ev.text)) { if (mic) mic.echoGuard = true; setState('speaking'); }
        break;
      case 'tutor.turn_done':
        if (ev.turnId !== currentTurn) break;
        turnDone = true;
        if (!player?.playing) idleHandler();
        break;
      default: break;
    }
  }

  function idleHandler() {
    if (ended) return;
    if (player?.playing) return;
    if (mic) mic.echoGuard = false;
    if (turnDone) releaseGreeting();
    if (state === 'speaking' || state === 'thinking' || state === 'connecting') setState(ptt ? 'ptt' : micOn ? 'listening' : 'muted');
  }

  /** The learner started talking: barge in on the tutor immediately. */
  function bargeIn() {
    if (phase === 'part1') return;
    if (player?.playing || !turnDone) {
      player?.flush();
      sendWs({ type: 'client.barge_in' });
      turnDone = true; currentTurn = -1;
    }
    setState('listening');
  }

  function sendClip(wav) {
    const clientId = `c${++clipSeq}`;
    bubble(`u-${clientId}`, 'user', '…', true);
    sendWs({ type: 'client.audio', clientId, wav: b64FromBuffer(wav) });
    if (phase !== 'part1') setState('thinking');
  }

  function startListening() {
    if (sttMode === 'browser') {
      if (!BrowserSTT.supported()) {
        fatal('Local Mode uses your browser\'s speech recognition, which this browser doesn\'t support. Use Chrome or Edge, or add a free Groq key so Whisper can transcribe.', 'stt');
        return;
      }
      stt = new BrowserSTT({
        lang: 'en-US',
        onSpeechStart: () => { if (!greetingGuard && micOn) bargeIn(); },
        onFinal: (text) => {
          if (greetingGuard || !micOn) return;
          const clientId = `c${++clipSeq}`;
          bubble(`u-${clientId}`, 'user', text, false);
          sendWs({ type: 'client.transcript', clientId, text });
          if (phase !== 'part1') setState('thinking');
        },
      });
      stt.start();
    }
    updateMicUi();
  }

  function fatal(message, code) {
    ended = true;
    cleanup();
    const keyIssue = code === 'missing_key' || code === 'auth_failed';
    showOverlay(`<h3>${keyIssue ? 'Free API key needed' : 'Can\'t start the session'}</h3><p class="muted">${esc(message)}</p>
      <div class="row wrap" style="justify-content:center">${keyIssue ? '<button class="btn primary" id="ovKeys">Open key settings</button>' : '<button class="btn primary" id="ovRetry">Try again</button>'}<button class="btn" id="ovLeave">Back</button></div>`);
    bindOverlayButtons();
  }

  function bindOverlayButtons() {
    $('#ovLeave', root)?.addEventListener('click', () => { cleanup(); opts.onExit(); });
    $('#ovKeys', root)?.addEventListener('click', () => { cleanup(); opts.onExit(); opts.openSettings('keys'); });
    $('#ovRetry', root)?.addEventListener('click', () => { cleanup(); opts.onRetry ? opts.onRetry() : opts.onExit(); });
    $('#ovEnd', root)?.addEventListener('click', () => endSession());
  }

  // ---------- lifecycle ----------
  async function begin() {
    player = new Player({ lang: profile === 'abitur' ? 'en-GB' : 'en-US' });
    player.onIdle = () => idleHandler();
    try { await player.unlock(); } catch { /* ignore */ }
    mic = new Mic({
      sensitivity: settings.micSensitivity || 'medium',
      patience: settings.eagerness || 'low',
      onSpeechStart: () => { if (!greetingGuard && micOn && !ptt) bargeIn(); },
      onUtterance: (wav) => { if (sttMode === 'groq') sendClip(wav); },
    });
    try {
      await mic.start();
    } catch (e) {
      ended = true; cleanup();
      showOverlay(`<h3>Microphone unavailable</h3><p class="muted">${esc(micErrorMessage(e))}</p><div class="row" style="justify-content:center"><button class="btn primary" id="ovRetry">Try again</button><button class="btn" id="ovLeave">Back</button></div>`);
      bindOverlayButtons();
      return;
    }
    mic.enabled = false; // greeting guard until the tutor's first turn finishes
    mic.monologue = isMock;
    mic.manual = ptt; mic.keepManual = ptt;
    orb = new Orb($('#orb', root), {
      profile,
      getMicLevel: () => (mic && (mic.enabled || mic.recording || phase === 'part1') ? mic.level() : 0),
      getMicWave: () => mic?.waveform(),
      getSpeakLevel: () => player?.level() || 0,
      getBands: (n) => player?.bands(n) || [],
    });
    setState('connecting');
    el.overlayText.textContent = 'Connecting to your tutor…';
    ws = new WebSocket(wsUrl(`/ws?profile=${encodeURIComponent(profile)}`));
    ws.onopen = () => sendWs({ type: 'client.start', ...opts.start });
    ws.onmessage = (m) => { let ev; try { ev = JSON.parse(m.data); } catch { return; } onEvent(ev); };
    ws.onclose = (e) => {
      if (reported || ended) return;
      if (e.code === 4001 || e.code === 4002 || e.code === 4000) return; // tutor.error already shown
      ended = true; cleanup();
      showOverlay('<h3>Disconnected</h3><p class="muted">The connection to the tutor server was lost. Is the server window still open?</p><div class="row" style="justify-content:center"><button class="btn primary" id="ovRetry">Reconnect</button><button class="btn" id="ovLeave">Back</button></div>');
      bindOverlayButtons();
    };
  }

  function endSession() {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    mic?.flush(); mic?.stop(); mic = null;
    stt?.stop(); stt = null;
    player?.flush();
    orb?.setState('thinking');
    if (ws && ws.readyState === 1) {
      sendWs({ type: 'client.end' });
      showOverlay('<div class="spinner"></div><h3>Preparing your feedback…</h3><p class="muted small">This takes a few seconds.</p>');
      setTimeout(() => { if (!reported) { cleanup(); toast('The report took too long — check your history later.', 'bad'); opts.onExit(); } }, 120000);
    } else { cleanup(); opts.onExit(); }
  }

  function cleanup() {
    clearInterval(timer);
    try { mic?.stop(); } catch { /* ignore */ }
    try { stt?.stop(); } catch { /* ignore */ }
    try { player?.close(); } catch { /* ignore */ }
    orb?.destroy();
    if (ws && ws.readyState <= 1 && !ended) { try { ws.close(); } catch { /* ignore */ } }
    mic = null; player = null; orb = null; stt = null;
  }

  // ---------- controls ----------
  $('#sBack', root).onclick = () => {
    if (readyAt && !ended && !confirm('Leave this session? Your progress will be saved, but you won\'t see the report now.')) return;
    ended = true; try { ws?.close(); } catch { /* ignore */ } cleanup(); opts.onExit();
  };
  $('#sSettings', root).onclick = () => opts.openSettings('profile');
  $('#endBtn', root).onclick = () => (readyAt ? endSession() : (cleanup(), opts.onExit()));
  el.spk.onclick = () => {
    const m = !player?.muted; player?.setMuted(m);
    el.spk.innerHTML = m ? icon.speakerOff : icon.speaker; el.spk.classList.toggle('active', m);
  };
  el.cc.onclick = () => {
    captions = !captions;
    el.transcript.classList.toggle('cc-off', !captions);
    el.cc.classList.toggle('active', captions); el.cc.setAttribute('aria-pressed', captions);
    if (!captions) toast('Captions hidden — pure listening practice.');
  };
  $('#pttToggle', root).onclick = (e) => {
    ptt = !ptt;
    e.currentTarget.textContent = ptt ? 'Push-to-talk: on' : 'Hands-free';
    e.currentTarget.setAttribute('aria-pressed', ptt);
    updateMicUi();
  };
  // Mic: tap to toggle (hands-free) or hold (push-to-talk)
  el.micBtn.addEventListener('pointerdown', (e) => {
    if (!ptt || !mic) return;
    e.preventDefault(); el.micBtn.setPointerCapture?.(e.pointerId);
    bargeIn(); mic.beginManual(); el.micBtn.classList.add('holding', 'live'); setState('listening');
  });
  const release = () => {
    if (!ptt || !mic || !mic.recording) return;
    el.micBtn.classList.remove('holding', 'live');
    mic.endManual();
    if (state === 'listening') setState(phase === 'part1' ? 'listening' : 'ptt');
  };
  el.micBtn.addEventListener('pointerup', release);
  el.micBtn.addEventListener('pointercancel', release);
  el.micBtn.addEventListener('click', () => { if (ptt) return; micOn = !micOn; updateMicUi(); });
  // Tap the orb while the tutor talks = interrupt and speak.
  $('#orb', root).parentElement.addEventListener('click', () => { if (player?.playing) bargeIn(); });

  $('#germanHelp', root)?.addEventListener('click', () => { bargeIn(); sendWs({ type: 'client.german_help' }); setState('thinking'); });
  $('#typeBtn', root).onclick = () => { $('#typeForm', root).classList.toggle('hidden'); $('#typeInput', root).focus(); };
  $('#typeForm', root).onsubmit = (e) => {
    e.preventDefault();
    const v = $('#typeInput', root).value.trim(); if (!v) return;
    bargeIn(); sendWs({ type: 'client.text', text: v });
    bubble(`t-${Date.now()}`, 'user', v); $('#typeInput', root).value = ''; setState('thinking');
  };
  $('#toPart2', root)?.addEventListener('click', () => {
    if (!readyAt) return;
    mic?.flush(); // send the last Vortrag chunk before switching phase
    sendWs({ type: 'client.start_part2' });
    $('#toPart2', root).disabled = true;
  });
  $('#showNotes', root)?.addEventListener('click', () => el.body.classList.toggle('show-notes'));
  $('#hideNotes', root)?.addEventListener('click', () => el.body.classList.remove('show-notes'));

  begin();
  return { destroy: () => { ended = true; try { ws?.close(); } catch { /* ignore */ } cleanup(); } };
}
