const PREFIX = 'nexo-pc-v1-';
const $ = id => document.getElementById(id);
let settings = {};
let myName = 'PC';
const RES = { '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440] };
const ICONS = {
  mouse: '<svg viewBox="0 0 24 24"><rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v4"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  pc: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  power: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3v9"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/></svg>'
};
function esc(t) { const d = document.createElement('div'); d.textContent = String(t); return d.innerHTML; }

// ================= utilidades =================
function setStatus(which, text, state) {
  $(which + '-status').textContent = text;
  $(which + '-dot').className = 'dot' + (state ? ' ' + state : '');
}
function formatId(d) { return String(d).replace(/\D/g, '').slice(0, 9).replace(/(\d{3})(?=\d)/g, '$1 '); }
function peerErrorText(err) {
  const map = {
    'peer-unavailable': 'PC não encontrado. Confira o ID e se o Nexo está transmitindo lá.',
    'network': 'Sem conexão com o servidor do Nexo.',
    'server-error': 'O servidor de conexão não respondeu. Tente de novo.',
    'socket-error': 'Conexão com o servidor caiu.',
    'socket-closed': 'Conexão com o servidor caiu.',
    'browser-incompatible': 'Recurso não suportado neste PC.'
  };
  return map[err.type] || ('Erro: ' + (err.message || err.type));
}
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}

// Qualidade alta: até 20 Mbps e 60 fps, priorizando fluidez
async function boostSender(pc) {
  if (!pc) return;
  for (const sender of pc.getSenders()) {
    if (!sender.track || sender.track.kind !== 'video') continue;
    const p = sender.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = (settings.bitrate || 20) * 1000000;
    p.encodings[0].maxFramerate = settings.fps || 60;
    p.degradationPreference = 'maintain-framerate';
    try { await sender.setParameters(p); } catch (e) { console.warn(e); }
  }
}

// ================= navegação e janela =================
document.querySelectorAll('.nav').forEach(b => b.onclick = () => {
  document.querySelectorAll('.nav').forEach(x => x.classList.toggle('active', x === b));
  for (const t of ['host', 'client', 'set']) $('tab-' + t).classList.toggle('hidden', b.dataset.tab !== t);
});
$('btn-min').onclick = () => nexo.minimize();
$('btn-close').onclick = () => nexo.close();

nexo.onUpdate(d => {
  const el = $('update-info');
  const txt = {
    checking: 'Procurando atualização...',
    downloading: 'Baixando atualização' + (d.percent != null ? ' ' + d.percent + '%' : '...'),
    available: 'Atualização disponível' + (d.version ? ' (v' + d.version + ')' : ''),
    ready: 'Atualização pronta. Instala quando ninguém estiver conectado.',
    installing: 'Instalando atualização...',
    latest: '', error: ''
  };
  el.textContent = txt[d.state] || '';
  const ut = $('upd-text'), dot = $('upd-dot');
  const v = $('version').textContent;
  if (d.state === 'latest') { ut.textContent = 'Versão ' + v.slice(1) + ' · você está na mais nova'; dot.className = 'dot ok'; }
  else if (d.state === 'error') { ut.textContent = 'Não foi possível procurar atualização.'; dot.className = 'dot bad'; }
  else if (txt[d.state]) { ut.textContent = txt[d.state]; dot.className = 'dot wait'; }
  $('btn-upd-install').classList.toggle('hidden', !(d.state === 'available' || (d.state === 'ready' && !settings.autoUpdate)));
});

// ================= ESTE PC (transmitir) =================
let hostPeer = null, hostStream = null, hosting = false, retryTimer = null, viewerSeq = 0;
const viewers = new Map();

function reportHost() { nexo.hostState({ hosting, viewers: viewers.size }); }

function refreshViewers() {
  const ul = $('viewers');
  ul.innerHTML = '';
  if (!viewers.size) {
    ul.innerHTML = '<div class="empty">Ninguém conectado</div>';
  } else {
    for (const [id, v] of viewers) {
      const row = document.createElement('div');
      row.className = 'item';
      row.innerHTML = '<span class="ic">' + (v.control ? ICONS.mouse : ICONS.eye) + '</span>' +
        '<span class="txt"><b>' + esc(v.name || ('Conexão ' + v.n)) + '</b><span>' +
        (v.control ? 'controlando' : 'só vendo') + (v.rtt != null ? ' · ' + v.rtt + ' ms' : '') + '</span></span>';
      const b = document.createElement('button');
      b.textContent = 'Desconectar';
      b.onclick = () => dropViewer(id);
      row.appendChild(b);
      ul.appendChild(row);
    }
  }
  $('host-pill').classList.toggle('hidden', !(hosting && hostPeer && hostPeer.open));
  updateMetrics();
  if (hosting && hostPeer && hostPeer.open) {
    setStatus('host', viewers.size ? 'Transmitindo para ' + viewers.size + (viewers.size === 1 ? ' pessoa' : ' pessoas') : 'Pronto. Esperando alguém conectar.', 'ok');
  }
  reportHost();
}

function dropViewer(id) {
  const v = viewers.get(id);
  if (!v) return;
  viewers.delete(id);
  try { v.call && v.call.close(); } catch (e) {}
  try { v.conn.close(); } catch (e) {}
  nexo.releaseAll();
  refreshViewers();
}

async function startHost() {
  if (hosting) return;
  settings = await nexo.getSettings();
  if (!settings.hasPassword) {
    setStatus('host', 'Defina uma senha antes de transmitir.', 'bad');
    $('pw').focus();
    return;
  }
  try {
    const [w, h] = RES[settings.resolution] || RES['1080p'];
    hostStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: settings.fps, max: settings.fps }, width: { ideal: w, max: w }, height: { ideal: h, max: h } },
      audio: true
    });
    hostStream.getAudioTracks().forEach(t => { t.enabled = !!settings.audio; });
  } catch (e) {
    setStatus('host', 'Não foi possível capturar a tela.', 'bad');
    return;
  }
  const vt = hostStream.getVideoTracks()[0];
  if (vt && 'contentHint' in vt) vt.contentHint = 'motion';
  if (vt) vt.onended = () => stopHost();

  hosting = true;
  $('btn-host').innerHTML = ICONS.power + 'Parar transmissão';
  $('btn-host').classList.add('stop');
  setStatus('host', 'Conectando ao servidor...', 'wait');
  reportHost();
  openPeer();
}

function openPeer() {
  if (!hosting) return;
  const peer = new Peer(PREFIX + settings.hostId);
  hostPeer = peer;

  peer.on('open', () => refreshViewers());
  peer.on('connection', onViewerConnection);
  peer.on('disconnected', () => {
    if (hosting && hostPeer === peer && !peer.destroyed) {
      setStatus('host', 'Reconectando ao servidor...', 'wait');
      try { peer.reconnect(); } catch (e) { scheduleRetry(); }
    }
  });
  peer.on('error', err => {
    if (err.type === 'peer-unavailable') return; // alguém saiu no meio da conexão
    if (['unavailable-id', 'network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
      setStatus('host', 'Reconectando ao servidor...', 'wait');
      scheduleRetry();
    } else {
      setStatus('host', peerErrorText(err), 'bad');
    }
  });
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  for (const id of [...viewers.keys()]) dropViewer(id);
  try { hostPeer && hostPeer.destroy(); } catch (e) {}
  hostPeer = null;
  if (hosting) retryTimer = setTimeout(openPeer, 5000);
}

function onViewerConnection(conn) {
  let authed = false;
  conn.on('data', async m => {
    if (!authed) {
      if (!m || m.t !== 'auth') return;
      const r = await nexo.checkPassword(m.pw);
      if (!r.ok) {
        conn.send({ t: 'auth-fail', reason: r.reason });
        setTimeout(() => { try { conn.close(); } catch (e) {} }, 600);
        return;
      }
      authed = true;
      conn.send({ t: 'auth-ok', control: r.control, name: myName });
      const call = hostPeer.call(conn.peer, hostStream);
      viewers.set(conn.peer, { conn, call, control: r.control, n: ++viewerSeq, name: String(m.name || '').slice(0, 40) });
      refreshViewers();
      call.on('close', () => dropViewer(conn.peer));
      call.on('error', () => dropViewer(conn.peer));
      setTimeout(() => boostSender(call.peerConnection), 1500);
      setTimeout(() => boostSender(call.peerConnection), 5000);
      return;
    }
    const v = viewers.get(conn.peer);
    if (v && v.control) nexo.input(m);
  });
  conn.on('close', () => dropViewer(conn.peer));
  conn.on('error', () => dropViewer(conn.peer));
}

function stopHost() {
  hosting = false;
  clearTimeout(retryTimer);
  for (const id of [...viewers.keys()]) dropViewer(id);
  if (hostStream) hostStream.getTracks().forEach(t => t.stop());
  try { hostPeer && hostPeer.destroy(); } catch (e) {}
  hostStream = null; hostPeer = null;
  $('btn-host').textContent = 'Começar a transmitir';
  $('btn-host').classList.remove('stop');
  $('host-pill').classList.add('hidden');
  setStatus('host', 'Parado', '');
  updateMetrics();
  reportHost();
}

$('btn-host').onclick = () => hosting ? stopHost() : startHost();

$('btn-copy').onclick = $('host-id').onclick = () => {
  navigator.clipboard.writeText(settings.hostId).then(() => setStatus('host', 'ID copiado!', hosting ? 'ok' : ''));
};

$('btn-pw').onclick = async () => {
  const pw = $('pw').value;
  if (pw.length < 4) { $('pw-note').textContent = 'A senha precisa ter pelo menos 4 caracteres.'; return; }
  settings = await nexo.setSettings({ password: pw });
  $('pw').value = '';
  $('pw-note').textContent = 'Senha salva. Use ela para conectar de outro PC.';
  $('pw').placeholder = 'Senha definida (digite para trocar)';
};
$('pw').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-pw').click(); });

$('opt-control').onchange = async e => {
  settings = await nexo.setSettings({ allowControl: e.target.checked });
  for (const v of viewers.values()) {
    v.control = e.target.checked;
    try { v.conn.send({ t: 'control', on: v.control }); } catch (err) {}
  }
  if (!e.target.checked) nexo.releaseAll();
  refreshViewers();
};
$('opt-autostart').onchange = async e => { settings = await nexo.setSettings({ autoStart: e.target.checked }); };
$('opt-windows').onchange = async e => { settings = await nexo.setSettings({ startWithWindows: e.target.checked }); };

// ================= CONECTAR (ver e controlar) =================
let clientPeer = null, clientConn = null, clientCall = null, statsTimer = null, connectTimer = null;
let controlAllowed = false, controlOn = true, gameMode = false, ending = false, currentId = '';
const downKeys = new Set(), downButtons = new Set();

$('c-id').addEventListener('input', e => { e.target.value = formatId(e.target.value); });
$('c-id').addEventListener('keydown', e => { if (e.key === 'Enter') $('c-pw').focus(); });
$('c-pw').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-connect').click(); });

$('btn-connect').onclick = () => {
  const id = $('c-id').value.replace(/\D/g, '');
  const pw = $('c-pw').value;
  if (id.length !== 9) { setStatus('client', 'O ID tem 9 números.', 'bad'); return; }
  if (!pw) { setStatus('client', 'Digite a senha.', 'bad'); return; }
  if (id === settings.hostId) { setStatus('client', 'Esse é o ID deste próprio PC.', 'bad'); return; }
  nexo.setSettings({ lastId: id });
  currentId = id;
  ending = false;
  $('btn-connect').disabled = true;
  setStatus('client', 'Procurando o PC...', 'wait');

  clientPeer = new Peer();
  clientPeer.on('open', () => {
    clientConn = clientPeer.connect(PREFIX + id, { reliable: true, serialization: 'json' });
    clientConn.on('open', () => { setStatus('client', 'Conferindo a senha...', 'wait'); clientConn.send({ t: 'auth', pw, name: myName }); });
    clientConn.on('data', onHostMessage);
    clientConn.on('close', () => endClient(clientCall ? 'A conexão foi encerrada.' : 'O PC recusou a conexão.'));
  });
  clientPeer.on('call', call => {
    clientCall = call;
    call.answer();
    call.on('stream', stream => {
      clearTimeout(connectTimer);
      const v = $('video');
      v.srcObject = stream;
      v.play().catch(() => {});
      openViewer();
      startStats(call.peerConnection);
    });
    call.on('close', () => endClient('A conexão foi encerrada.'));
  });
  clientPeer.on('error', err => endClient(peerErrorText(err)));
  connectTimer = setTimeout(() => {
    if (!$('video').srcObject) endClient('Não foi possível conectar. A rede pode estar bloqueando a conexão.');
  }, 25000);
};

function onHostMessage(m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'auth-ok') {
    controlAllowed = !!m.control;
    if ($('opt-remember').checked) saveRecent(currentId, m.name);
    setStatus('client', 'Senha certa. Recebendo a imagem...', 'wait');
  } else if (m.t === 'auth-fail') {
    endClient(m.reason || 'Senha incorreta.');
  } else if (m.t === 'control') {
    controlAllowed = !!m.on;
    if (!controlAllowed) releaseRemote();
    updateBar();
    toast(controlAllowed ? 'O controle foi liberado.' : 'O PC desativou o controle. Agora você só está vendo.');
  }
}

function sendInput(m) {
  if (clientConn && clientConn.open && controlAllowed && controlOn) clientConn.send(m);
}

function openViewer() {
  $('viewer').classList.remove('hidden');
  setStatus('client', 'Conectado', 'ok');
  $('btn-connect').disabled = false;
  updateBar();
  bumpIdle();
}

function updateBar() {
  const c = $('v-control');
  c.querySelector('span').textContent = controlAllowed ? 'Controle' : 'Só vendo';
  c.classList.toggle('on', controlAllowed && controlOn);
  c.disabled = !controlAllowed;
  $('v-mute').classList.toggle('on', !video.muted);
  $('v-game').classList.toggle('on', gameMode);
}

function releaseRemote() {
  for (const c of downKeys) sendInputRaw({ t: 'ku', c });
  for (const b of downButtons) sendInputRaw({ t: 'mu', b });
  downKeys.clear(); downButtons.clear();
}
function sendInputRaw(m) { if (clientConn && clientConn.open) clientConn.send(m); }

function endClient(msg) {
  if (ending) return;
  ending = true;
  clearTimeout(connectTimer);
  clearInterval(statsTimer);
  releaseRemote();
  if (document.pointerLockElement) document.exitPointerLock();
  nexo.fullscreen(false);
  gameMode = false;
  $('viewer').classList.add('hidden');
  $('video').srcObject = null;
  try { clientPeer && clientPeer.destroy(); } catch (e) {}
  clientPeer = null; clientConn = null; clientCall = null;
  $('btn-connect').disabled = false;
  setStatus('client', msg || 'Desconectado', msg ? 'bad' : '');
}

function startStats(pc) {
  let last = null;
  clearInterval(statsTimer);
  statsTimer = setInterval(async () => {
    if (!pc) return;
    const report = await pc.getStats();
    let fps = 0, mbps = 0, rtt = null, res = '';
    report.forEach(s => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        fps = s.framesPerSecond || 0;
        if (s.frameWidth) res = s.frameWidth + 'x' + s.frameHeight;
        if (last) mbps = ((s.bytesReceived - last.bytes) * 8) / ((s.timestamp - last.ts) * 1000);
        last = { bytes: s.bytesReceived, ts: s.timestamp };
      }
      if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) rtt = Math.round(s.currentRoundTripTime * 1000);
    });
    $('stats-text').textContent = Math.round(fps) + ' fps · ' + mbps.toFixed(1) + ' Mbps' +
      (rtt != null ? ' · ' + rtt + ' ms' : '') + (res ? ' · ' + res : '');
  }, 1000);
}

// ---------- mouse ----------
const video = $('video');
let pendingAbs = null, relX = 0, relY = 0;

function videoPoint(e) {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const scale = Math.min(r.width / vw, r.height / vh);
  const w = vw * scale, h = vh * scale;
  const x = (e.clientX - (r.left + (r.width - w) / 2)) / w;
  const y = (e.clientY - (r.top + (r.height - h) / 2)) / h;
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  return { x, y };
}

// Junta os movimentos e manda no máximo uma vez por quadro
function flushMouse() {
  if (pendingAbs) { sendInput({ t: 'mm', x: pendingAbs.x, y: pendingAbs.y }); pendingAbs = null; }
  if (relX || relY) { sendInput({ t: 'mr', dx: relX, dy: relY }); relX = 0; relY = 0; }
  requestAnimationFrame(flushMouse);
}
requestAnimationFrame(flushMouse);

video.addEventListener('mousemove', e => {
  bumpIdle();
  if (document.pointerLockElement === video) { relX += e.movementX; relY += e.movementY; return; }
  const p = videoPoint(e);
  if (p) pendingAbs = p;
});
video.addEventListener('mousedown', e => {
  e.preventDefault();
  video.focus();
  if (gameMode && document.pointerLockElement !== video) { video.requestPointerLock(); return; }
  if (e.button > 2) return;
  if (document.pointerLockElement !== video) {
    const p = videoPoint(e);
    if (!p) return;
    sendInput({ t: 'mm', x: p.x, y: p.y });
  }
  downButtons.add(e.button);
  sendInput({ t: 'md', b: e.button });
});
window.addEventListener('mouseup', e => {
  if (!downButtons.has(e.button)) return;
  downButtons.delete(e.button);
  sendInput({ t: 'mu', b: e.button });
});
video.addEventListener('contextmenu', e => e.preventDefault());
video.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.deltaY) sendInput({ t: 'wh', d: -Math.sign(e.deltaY) * 120 });
}, { passive: false });

document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement && gameMode && !$('viewer').classList.contains('hidden')) {
    toast('Mouse solto. Clique na tela para travar de novo.');
  }
});

// ---------- teclado ----------
function viewerActive() { return !$('viewer').classList.contains('hidden'); }
window.addEventListener('keydown', e => {
  if (!viewerActive() || !e.code) return;
  e.preventDefault();
  downKeys.add(e.code);
  sendInput({ t: 'kd', c: e.code });
}, true);
window.addEventListener('keyup', e => {
  if (!viewerActive() || !e.code) return;
  e.preventDefault();
  downKeys.delete(e.code);
  sendInput({ t: 'ku', c: e.code });
}, true);
window.addEventListener('blur', () => { if (viewerActive()) releaseRemote(); });

// ---------- barra da tela remota ----------
let idleTimer = null;
function bumpIdle() {
  $('viewer').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => $('viewer').classList.add('idle'), 2500);
}
$('bar').addEventListener('mousemove', bumpIdle);

$('v-control').onclick = () => {
  controlOn = !controlOn;
  if (!controlOn) releaseRemote();
  updateBar();
};
$('v-game').onclick = () => {
  gameMode = !gameMode;
  updateBar();
  if (gameMode) { video.requestPointerLock(); toast('Modo jogo: o mouse fica preso na tela. ESC solta.'); }
  else if (document.pointerLockElement) document.exitPointerLock();
};
let isFull = false;
$('v-full').onclick = () => nexo.fullscreen(!isFull);
nexo.onFullscreen(v => { isFull = v; $('v-full').querySelector('span').textContent = v ? 'Sair da tela cheia' : 'Tela cheia'; });
$('v-mute').onclick = () => {
  video.muted = !video.muted;
  $('v-mute').querySelector('span').textContent = video.muted ? 'Mudo' : 'Som';
  updateBar();
};
$('v-exit').onclick = () => endClient();

// ================= início =================
(async () => {
  settings = await nexo.getSettings();
  $('host-id').textContent = formatId(settings.hostId);
  $('opt-control').checked = settings.allowControl;
  $('opt-autostart').checked = settings.autoStart;
  $('opt-windows').checked = settings.startWithWindows;
  if (settings.hasPassword) $('pw').placeholder = 'Senha definida (digite para trocar)';
  if (settings.lastId) $('c-id').value = formatId(settings.lastId);
  const info = await nexo.info();
  myName = info.hostname || 'PC';
  $('version').textContent = 'v' + info.version;
  $('upd-text').textContent = 'Versão ' + info.version;
  $('opt-remember').checked = settings.rememberPc;
  renderSettings();
  renderRecents();
  updateMetrics();
  if (settings.autoStart && settings.hasPassword) startHost();
})();

// ================= métricas da transmissão =================
function updateMetrics() {
  const vt = hostStream && hostStream.getVideoTracks()[0];
  const st = vt ? vt.getSettings() : null;
  $('m-res').textContent = st && st.width ? st.width + '×' + st.height : (settings.resolution || '-');
  $('m-fps').textContent = (st && st.frameRate ? Math.round(st.frameRate) : settings.fps) + ' fps';
  $('m-rate').textContent = settings.bitrate + ' Mbps';
  const hasAudio = hostStream ? hostStream.getAudioTracks().length > 0 : true;
  $('m-audio').textContent = settings.audio && hasAudio ? 'Ligado' : 'Desligado';
}

// Atraso de cada pessoa conectada, a cada 2 segundos
setInterval(async () => {
  if (!viewers.size) return;
  let changed = false;
  for (const v of viewers.values()) {
    const pc = v.call && v.call.peerConnection;
    if (!pc) continue;
    try {
      const rep = await pc.getStats();
      rep.forEach(s => {
        if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) {
          const ms = Math.round(s.currentRoundTripTime * 1000);
          if (ms !== v.rtt) { v.rtt = ms; changed = true; }
        }
      });
    } catch (e) {}
  }
  if (changed) refreshViewers();
}, 2000);

// ================= recentes =================
function saveRecent(id, name) {
  if (!id) return;
  const list = (settings.recents || []).filter(r => r.id !== id);
  list.unshift({ id, name: name || 'PC', at: Date.now() });
  settings.recents = list.slice(0, 8);
  nexo.setSettings({ recents: settings.recents }).then(s => { settings = s; renderRecents(); });
}
function whenText(t) {
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return 'hoje';
  if (days === 1) return 'ontem';
  return 'há ' + days + ' dias';
}
function renderRecents() {
  const box = $('recents');
  box.innerHTML = '';
  const list = settings.recents || [];
  if (!list.length) { box.innerHTML = '<div class="empty">Os PCs que você conectar aparecem aqui.</div>'; return; }
  for (const r of list) {
    const row = document.createElement('div');
    row.className = 'item';
    row.innerHTML = '<span class="ic">' + ICONS.pc + '</span><span class="txt"><b>' + esc(r.name) + '</b><span>' +
      formatId(r.id) + ' · ' + whenText(r.at) + '</span></span>';
    const go = document.createElement('button');
    go.className = 'go'; go.textContent = 'Conectar';
    go.onclick = () => { $('c-id').value = formatId(r.id); $('c-pw').focus(); setStatus('client', 'Digite a senha de ' + r.name + '.', ''); };
    const del = document.createElement('button');
    del.className = 'del'; del.textContent = '✕'; del.setAttribute('aria-label', 'Remover');
    del.onclick = async () => { settings = await nexo.setSettings({ recents: (settings.recents || []).filter(x => x.id !== r.id) }); renderRecents(); };
    row.appendChild(go); row.appendChild(del);
    box.appendChild(row);
  }
}
$('opt-remember').onchange = async e => { settings = await nexo.setSettings({ rememberPc: e.target.checked }); };

// ================= ajustes =================
function renderSettings() {
  document.querySelectorAll('#seg-res button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.resolution));
  document.querySelectorAll('#seg-fps button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) === settings.fps));
  $('rate').value = settings.bitrate;
  $('rate-out').textContent = settings.bitrate + ' Mbps';
  $('opt-audio').checked = settings.audio;
  $('opt-update').checked = settings.autoUpdate;
}

// Aplica na hora, se estiver transmitindo
async function applyQuality() {
  if (!hostStream) { updateMetrics(); return; }
  const vt = hostStream.getVideoTracks()[0];
  const [w, h] = RES[settings.resolution] || RES['1080p'];
  try { await vt.applyConstraints({ width: { ideal: w, max: w }, height: { ideal: h, max: h }, frameRate: { ideal: settings.fps, max: settings.fps } }); } catch (e) {}
  hostStream.getAudioTracks().forEach(t => { t.enabled = !!settings.audio; });
  for (const v of viewers.values()) boostSender(v.call && v.call.peerConnection);
  setTimeout(updateMetrics, 500);
}

async function changeSetting(patch) {
  settings = await nexo.setSettings(patch);
  renderSettings();
  applyQuality();
}
document.querySelectorAll('#seg-res button').forEach(b => b.onclick = () => changeSetting({ resolution: b.dataset.v }));
document.querySelectorAll('#seg-fps button').forEach(b => b.onclick = () => changeSetting({ fps: Number(b.dataset.v) }));
$('rate').oninput = e => { $('rate-out').textContent = e.target.value + ' Mbps'; };
$('rate').onchange = e => changeSetting({ bitrate: Number(e.target.value) });
$('opt-audio').onchange = e => changeSetting({ audio: e.target.checked });
$('opt-update').onchange = async e => { settings = await nexo.setSettings({ autoUpdate: e.target.checked }); };
$('btn-upd-check').onclick = () => nexo.checkUpdate();
$('btn-upd-install').onclick = () => nexo.installUpdate();
