(() => {
  const MAP = window.MAP_DATA;

  // Per-tab persistent session ID (survives F5 reload, unique on new tabs!)
  if (!window.name || !window.name.startsWith('k4sess_')) {
    const rnd = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
    window.name = 'k4sess_' + rnd;
  }
  const TAB_SESSION_ID = window.name;

  // ==========================================================================
  // WEB AUDIO PROCEDURAL SFX
  // ==========================================================================
  let soundEnabled = true;
  let audioCtx = null;

  function ensureAudio() {
    if (!soundEnabled) return null;
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playSfx(kind) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (kind === 'click') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 0.06);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.start(now);
      osc.stop(now + 0.07);
    } else if (kind === 'task') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(660, now + 0.09);
      osc.frequency.setValueAtTime(880, now + 0.18);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      osc.start(now);
      osc.stop(now + 0.33);
    } else if (kind === 'meeting') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.linearRampToValueAtTime(620, now + 0.22);
      osc.frequency.linearRampToValueAtTime(320, now + 0.44);
      osc.frequency.linearRampToValueAtTime(620, now + 0.66);
      gain.gain.setValueAtTime(0.13, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
      osc.start(now);
      osc.stop(now + 0.74);
    } else if (kind === 'alert') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.setValueAtTime(190, now + 0.12);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.start(now);
      osc.stop(now + 0.27);
    } else if (kind === 'win') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(392, now);
      osc.frequency.setValueAtTime(523.25, now + 0.12);
      osc.frequency.setValueAtTime(659.25, now + 0.24);
      osc.frequency.setValueAtTime(783.99, now + 0.36);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      osc.start(now);
      osc.stop(now + 0.66);
    }
  }

  // ==========================================================================
  // UNIFIED NETWORKING: WEBRTC (PEERJS P2P) + LOCAL LAN WEBSOCKET
  // ==========================================================================
  const PEER_PREFIX = 'karantina4-v1-';
  const PEER_OPTIONS = {
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
      ]
    }
  };

  let transportMode = null; // 'p2p-host' | 'p2p-guest' | 'lan'
  let activeRoomCode = '';
  let peerInstance = null;
  let guestConn = null;
  let localHostEngine = null;
  let ws = null;
  let sendFn = null;

  let myId = null;
  let state = null;
  let prevPhase = 'lobby';
  let activeModalType = null;

  const renderPos = new Map();

  const screens = {
    join: document.getElementById('screen-join'),
    lobby: document.getElementById('screen-lobby'),
    game: document.getElementById('screen-game')
  };

  function showScreen(name) {
    for (const [k, el] of Object.entries(screens)) {
      el.classList.toggle('active', k === name);
    }
  }

  function setJoinFeedback(statusText, errorText) {
    const st = document.getElementById('join-status');
    const er = document.getElementById('join-error');
    if (statusText) {
      st.textContent = statusText;
      st.classList.remove('hidden');
    } else {
      st.classList.add('hidden');
    }
    if (errorText) {
      er.textContent = errorText;
      er.classList.remove('hidden');
    } else {
      er.classList.add('hidden');
    }
  }

  function showToast(text, tone = 'info') {
    const container = document.getElementById('toast-container');
    const div = document.createElement('div');
    div.className = `toast ${tone}`;
    div.textContent = text;
    container.appendChild(div);
    if (tone === 'danger' || tone === 'warn') playSfx('alert');
    else if (tone === 'success') playSfx('task');
    setTimeout(() => div.remove(), 3800);
  }

  function send(obj) {
    if (sendFn) sendFn(obj);
  }

  function teardownConnection() {
    sendFn = null;
    if (localHostEngine) {
      localHostEngine.destroy();
      localHostEngine = null;
    }
    if (guestConn) {
      try { guestConn.close(); } catch (_) {}
      guestConn = null;
    }
    if (peerInstance) {
      try { peerInstance.destroy(); } catch (_) {}
      peerInstance = null;
    }
    if (ws) {
      try { ws.close(); } catch (_) {}
      ws = null;
    }
    state = null;
    myId = null;
    activeRoomCode = '';
    transportMode = null;
  }

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 5; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function handleIncomingMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'join_error') {
      setJoinFeedback('', msg.message);
      teardownConnection();
      showScreen('join');
      return;
    }

    if (msg.type === 'joined') {
      myId = msg.playerId;
      setJoinFeedback('', '');
      return;
    }

    if (msg.type === 'toast') {
      showToast(msg.text, msg.tone);
      return;
    }

    if (msg.type === 'role_reveal') {
      showRoleSplash(msg.role, msg.playerCount);
      return;
    }

    if (msg.type === 'state') {
      handleServerState(msg);
    }
  }

  // -------------------- MODE 1: P2P WEBRTC HOST --------------------
  function startP2pHost(playerName) {
    if (typeof window.Peer === 'undefined') {
      setJoinFeedback('', 'PeerJS kütüphanesi yüklenemedi. İnternet bağlantınızı kontrol edin.');
      return;
    }
    teardownConnection();
    transportMode = 'p2p-host';
    const code = generateRoomCode();
    activeRoomCode = code;
    setJoinFeedback(`Oda kuruluyor (${code})...`, '');

    const peer = new window.Peer(PEER_PREFIX + code, PEER_OPTIONS);
    peerInstance = peer;

    peer.on('open', () => {
      localHostEngine = window.createKarantinaEngine(MAP, (targetClient, payload) => {
        if (targetClient.isLocal) {
          queueMicrotask(() => handleIncomingMessage(payload));
        } else if (targetClient.conn && targetClient.conn.open) {
          try { targetClient.conn.send(payload); } catch (_) {}
        }
      });

      const localClient = { id: 'host_local', isLocal: true, playerId: null };
      sendFn = (obj) => {
        if (localHostEngine) localHostEngine.handleClientMessage(localClient, obj);
      };

      send({ type: 'join', name: playerName, sessionId: TAB_SESSION_ID });
    });

    peer.on('connection', (conn) => {
      const remoteClient = { id: conn.peer, isLocal: false, conn, playerId: null };
      conn.on('data', (data) => {
        if (!localHostEngine) return;
        const parsed = typeof data === 'string' ? safeJson(data) : data;
        if (parsed) localHostEngine.handleClientMessage(remoteClient, parsed);
      });
      const onDrop = () => {
        if (localHostEngine) localHostEngine.handleClientDisconnect(remoteClient);
      };
      conn.on('close', onDrop);
      conn.on('error', onDrop);
    });

    peer.on('error', (err) => {
      if (err && err.type === 'unavailable-id') {
        startP2pHost(playerName);
        return;
      }
      setJoinFeedback('', `Bağlantı hatası: ${err?.type || 'Bilinmeyen hata'}`);
    });
  }

  // -------------------- MODE 2: P2P WEBRTC GUEST --------------------
  function joinP2pRoom(playerName, rawCode) {
    if (typeof window.Peer === 'undefined') {
      setJoinFeedback('', 'PeerJS kütüphanesi yüklenemedi. İnternet bağlantınızı kontrol edin.');
      return;
    }
    const code = String(rawCode || '').trim().toUpperCase();
    if (code.length < 4) {
      setJoinFeedback('', 'Lütfen geçerli bir 5 haneli oda kodu girin.');
      return;
    }

    teardownConnection();
    transportMode = 'p2p-guest';
    activeRoomCode = code;
    setJoinFeedback(`${code} kodlu odaya bağlanılıyor...`, '');

    const peer = new window.Peer(undefined, PEER_OPTIONS);
    peerInstance = peer;
    let connected = false;

    const timeout = setTimeout(() => {
      if (!connected) {
        teardownConnection();
        showScreen('join');
        setJoinFeedback('', `${code} kodlu aktif bir oda bulunamadı. Kodu kontrol edin.`);
      }
    }, 10000);

    peer.on('open', () => {
      const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
      guestConn = conn;

      conn.on('open', () => {
        connected = true;
        clearTimeout(timeout);
        sendFn = (obj) => {
          if (conn.open) conn.send(obj);
        };
        send({ type: 'join', name: playerName, sessionId: TAB_SESSION_ID });
      });

      conn.on('data', (data) => {
        const parsed = typeof data === 'string' ? safeJson(data) : data;
        if (parsed) handleIncomingMessage(parsed);
      });

      conn.on('close', () => {
        clearTimeout(timeout);
        if (transportMode === 'p2p-guest') {
          teardownConnection();
          showScreen('join');
          setJoinFeedback('', 'Oda kurucusuyla bağlantı kesildi.');
        }
      });
    });

    peer.on('error', (err) => {
      clearTimeout(timeout);
      teardownConnection();
      showScreen('join');
      setJoinFeedback('', err?.type === 'peer-unavailable'
        ? `${code} kodlu oda bulunamadı veya kapatılmış.`
        : `Bağlantı hatası: ${err?.type || 'Bilinmiyor'}`);
    });
  }

  // -------------------- MODE 3: LOCAL LAN WEBSOCKET --------------------
  function joinLocalLanServer(playerName) {
    teardownConnection();
    transportMode = 'lan';
    setJoinFeedback('Yerel ağ sunucusuna bağlanılıyor...', '');

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}`);

    ws.onopen = () => {
      sendFn = (obj) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(obj));
        }
      };
      send({ type: 'join', name: playerName, sessionId: TAB_SESSION_ID });
    };

    ws.onmessage = (ev) => {
      const msg = safeJson(ev.data);
      if (msg) handleIncomingMessage(msg);
    };

    ws.onerror = () => {
      setJoinFeedback('', 'Yerel sunucuya ulaşılamadı. Online Oda Kur seçeneğini kullanabilirsiniz.');
    };

    ws.onclose = () => {
      if (transportMode === 'lan') {
        teardownConnection();
        showScreen('join');
        setJoinFeedback('', 'Yerel sunucu bağlantısı kapandı.');
      }
    };
  }

  function safeJson(str) {
    try { return JSON.parse(str); } catch (_) { return null; }
  }

  // Check if running on local node server.js (/api/info exists)
  fetch('./api/info')
    .then(r => (r.ok ? r.json() : null))
    .then(info => {
      if (!info || !Array.isArray(info.lanUrls)) return;
      document.getElementById('lan-direct-wrap').classList.remove('hidden');
      const box = document.getElementById('lan-urls');
      box.textContent = info.lanUrls.length > 0 ? info.lanUrls.join('   |   ') : window.location.origin;
    })
    .catch(() => {});

  // Pre-fill Room Code from ?oda=XXXXX invite URL
  const urlParams = new URLSearchParams(window.location.search);
  const invitedCode = urlParams.get('oda');
  const codeInput = document.getElementById('input-room-code');
  if (invitedCode) {
    codeInput.value = invitedCode.trim().toUpperCase().slice(0, 5);
  }

  const nameInput = document.getElementById('input-name');
  if (urlParams.get('test') === '1') {
    nameInput.value = `Oyuncu ${Math.floor(10 + Math.random() * 89)}`;
  } else {
    nameInput.value = localStorage.getItem('k4_name') || '';
  }

  function getCleanPlayerName() {
    const n = nameInput.value.trim() || `Astronot ${Math.floor(10 + Math.random() * 89)}`;
    if (urlParams.get('test') !== '1') {
      localStorage.setItem('k4_name', n);
    }
    return n;
  }

  document.getElementById('btn-host-p2p').addEventListener('click', () => {
    ensureAudio();
    playSfx('click');
    startP2pHost(getCleanPlayerName());
  });

  document.getElementById('btn-join-p2p').addEventListener('click', () => {
    ensureAudio();
    playSfx('click');
    joinP2pRoom(getCleanPlayerName(), codeInput.value);
  });

  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('btn-join-p2p').click();
  });

  document.getElementById('btn-join-lan').addEventListener('click', () => {
    ensureAudio();
    playSfx('click');
    joinLocalLanServer(getCleanPlayerName());
  });

  document.getElementById('btn-leave-room').addEventListener('click', () => {
    playSfx('click');
    teardownConnection();
    showScreen('join');
  });

  document.getElementById('btn-copy-code').addEventListener('click', () => {
    if (!activeRoomCode) return;
    navigator.clipboard.writeText(activeRoomCode).then(() => {
      showToast(`Oda kodu kopyalandı: ${activeRoomCode}`, 'success');
    }).catch(() => {});
  });

  document.getElementById('btn-copy-link').addEventListener('click', () => {
    if (!activeRoomCode) return;
    const base = `${location.origin}${location.pathname}`;
    const link = `${base}?oda=${activeRoomCode}`;
    navigator.clipboard.writeText(link).then(() => {
      showToast('Davet linki panoya kopyalandı! Arkadaşlarına gönderebilirsin.', 'success');
    }).catch(() => {});
  });

  document.getElementById('btn-open-tab').addEventListener('click', () => {
    if (!activeRoomCode) return;
    const base = `${location.origin}${location.pathname}`;
    window.open(`${base}?oda=${activeRoomCode}&test=1`, '_blank');
  });

  document.getElementById('btn-sound-toggle').addEventListener('click', (e) => {
    soundEnabled = !soundEnabled;
    e.currentTarget.textContent = soundEnabled ? '🔊 Ses' : '🔇 Sessiz';
  });

  // ==========================================================================
  // LOBBY & OVERLAY UPDATES
  // ==========================================================================
  let sigColors = '';
  let sigLobbyPlayers = '';
  let sigChat = '';
  let sigTasks = '';
  let sigActions = '';
  let sigMeetingCards = '';

  function showRoleSplash(role, count) {
    closeModal();
    const ov = document.getElementById('overlay-role');
    const card = document.getElementById('role-splash-card');
    const title = document.getElementById('role-splash-title');
    const desc = document.getElementById('role-splash-desc');

    card.classList.toggle('impostor', role === 'impostor');
    if (role === 'impostor') {
      title.textContent = '🦠 HAİNSİN!';
      title.style.color = '#f43f5e';
      desc.textContent = 'Mürettebatı fark ettirmeden enfekte et, terminallere gizli virüs kur veya onları yanlış kişiyi karantinaya almaya ikna et!';
    } else {
      title.textContent = '👨‍🚀 MASUMSUN';
      title.style.color = '#38bdf8';
      desc.textContent = `${count} kişilik ekipte 1 Hain var! Görevleri tamamla, Revirde taran, kamera ve sensör kayıtlarıyla Hain'i yakala!`;
    }

    ov.classList.remove('hidden');
    playSfx('win');
    setTimeout(() => ov.classList.add('hidden'), 3600);
  }

  function handleServerState(nextState) {
    state = nextState;

    for (const p of state.players) {
      if (p.visible && p.x !== null && p.y !== null) {
        if (!renderPos.has(p.id)) {
          renderPos.set(p.id, { x: p.x, y: p.y, walkPhase: 0 });
        }
      } else {
        renderPos.delete(p.id);
      }
    }

    if (state.phase === 'lobby') {
      showScreen('lobby');
      closeModal();
      document.getElementById('overlay-meeting').classList.add('hidden');
      document.getElementById('overlay-end').classList.add('hidden');
      renderLobbyUI();
    } else {
      showScreen('game');
      renderGameHud();

      if (state.phase === 'meeting' || state.phase === 'vote_reveal') {
        if (prevPhase === 'playing') {
          closeModal();
          playSfx('meeting');
        }
        document.getElementById('overlay-meeting').classList.remove('hidden');
        document.getElementById('overlay-end').classList.add('hidden');
        renderMeetingUI();
      } else if (state.phase === 'ended') {
        closeModal();
        document.getElementById('overlay-meeting').classList.add('hidden');
        document.getElementById('overlay-end').classList.remove('hidden');
        if (prevPhase !== 'ended') playSfx('win');
        renderEndUI();
      } else {
        document.getElementById('overlay-meeting').classList.add('hidden');
        document.getElementById('overlay-end').classList.add('hidden');
      }
    }

    renderChatLists();
    prevPhase = state.phase;
  }

  function renderLobbyUI() {
    const isHost = state.hostId === myId;
    document.getElementById('lobby-count-text').textContent =
      `Bağlı Oyuncu: ${state.players.length} / 6 (4 Kişi İçin Özel Dengelenmiştir)`;

    const isP2P = transportMode === 'p2p-host' || transportMode === 'p2p-guest';
    document.getElementById('p2p-code-box').classList.toggle('hidden', !isP2P);
    document.getElementById('lan-box').classList.toggle('hidden', isP2P);
    if (isP2P) {
      document.getElementById('lobby-room-code').textContent = activeRoomCode;
    }

    document.getElementById('host-bot-controls').classList.toggle('hidden', !isHost);
    document.getElementById('btn-start-game').classList.toggle('hidden', !isHost);
    document.getElementById('guest-wait-msg').classList.toggle('hidden', isHost);

    const mePlayer = state.players.find(p => p.id === myId);
    const takenIds = state.players.filter(p => p.id !== myId).map(p => p.colorId);
    const nextColorSig = JSON.stringify({ my: mePlayer?.colorId, takenIds });
    if (nextColorSig !== sigColors) {
      sigColors = nextColorSig;
      const picker = document.getElementById('color-picker');
      picker.innerHTML = '';
      for (const c of state.suitColors) {
        const btn = document.createElement('button');
        const isTaken = takenIds.includes(c.id);
        const isSelected = mePlayer && mePlayer.colorId === c.id;
        btn.className = `color-swatch ${isSelected ? 'selected' : ''} ${isTaken ? 'taken' : ''}`;
        btn.style.background = c.hex;
        btn.title = c.name;
        btn.disabled = isTaken;
        btn.addEventListener('click', () => {
          playSfx('click');
          send({ type: 'select_color', colorId: c.id });
        });
        picker.appendChild(btn);
      }
    }

    const nextPSig = JSON.stringify(state.players.map(p => [p.id, p.name, p.colorHex, state.hostId]));
    if (nextPSig !== sigLobbyPlayers) {
      sigLobbyPlayers = nextPSig;
      const wrap = document.getElementById('lobby-players');
      wrap.innerHTML = '';
      for (const p of state.players) {
        const div = document.createElement('div');
        div.className = 'player-chip';
        const crown = p.id === state.hostId ? ' 👑' : '';
        const you = p.id === myId ? ' (Sen)' : '';
        div.innerHTML = `
          <div class="suit-dot" style="background:${p.colorHex}"></div>
          <div style="font-size:13.5px;font-weight:700">${escapeHtml(p.name)}${you}${crown}</div>
        `;
        wrap.appendChild(div);
      }
    }
  }

  document.getElementById('btn-add-bot').addEventListener('click', () => {
    playSfx('click');
    send({ type: 'add_bot' });
  });
  document.getElementById('btn-remove-bot').addEventListener('click', () => {
    playSfx('click');
    send({ type: 'remove_bot' });
  });
  document.getElementById('btn-start-game').addEventListener('click', () => {
    playSfx('click');
    send({ type: 'start_game' });
  });
  document.getElementById('btn-return-lobby').addEventListener('click', () => {
    playSfx('click');
    send({ type: 'return_lobby' });
  });

  document.getElementById('lobby-chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('lobby-chat-input');
    if (inp.value.trim()) {
      send({ type: 'chat', text: inp.value.trim() });
      inp.value = '';
    }
  });
  document.getElementById('meeting-chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('meeting-chat-input');
    if (inp.value.trim()) {
      send({ type: 'chat', text: inp.value.trim() });
      inp.value = '';
    }
  });
  document.getElementById('quick-phrases').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    playSfx('click');
    send({ type: 'chat', text: chip.dataset.msg });
  });

  function renderChatLists() {
    if (!state) return;
    const lastId = state.chat.length ? state.chat[state.chat.length - 1].id + state.chat.length : 'empty';
    if (lastId === sigChat) return;
    sigChat = lastId;

    const html = state.chat.map(m => {
      if (m.system) {
        return `<div class="chat-msg sys ${m.tone || ''}">⚡ ${escapeHtml(m.text)}</div>`;
      }
      return `<div class="chat-msg"><strong style="color:${m.senderColor}">${escapeHtml(m.senderName)}:</strong> ${escapeHtml(m.text)}</div>`;
    }).join('');

    for (const id of ['lobby-chat-list', 'meeting-chat-list']) {
      const el = document.getElementById(id);
      el.innerHTML = html;
      el.scrollTop = el.scrollHeight;
    }
  }

  // ==========================================================================
  // GAMEPLAY HUD & CONTEXTUAL ACTION CLUSTER
  // ==========================================================================
  document.getElementById('btn-toggle-tasks').addEventListener('click', () => {
    document.getElementById('hud-task-items').classList.toggle('collapsed');
  });

  document.getElementById('btn-map-toggle').addEventListener('click', () => {
    if (activeModalType === 'minimap') closeModal();
    else openMinimapModal();
  });

  function renderGameHud() {
    const me = state.me;
    document.getElementById('hud-task-pct').textContent = `%${state.taskStats.percent}`;
    document.getElementById('hud-task-fill').style.width = `${state.taskStats.percent}%`;

    const sabPct = Math.floor(state.sabotageProgress);
    document.getElementById('hud-sab-pct').textContent = `%${sabPct}`;
    document.getElementById('hud-sab-fill').style.width = `${Math.min(100, state.sabotageProgress)}%`;

    const roleBadge = document.getElementById('hud-role-badge');
    roleBadge.className = `role-badge ${me.role}`;
    roleBadge.textContent = me.role === 'impostor' ? '🦠 HAİN' : '👨‍🚀 MASUM';

    const room = MAP.getRoomAt(me.x, me.y);
    document.getElementById('hud-room-badge').textContent = `📍 ${room.shortName}`;
    document.getElementById('hud-wrong-votes').textContent = `⚖️ Hata: ${state.wrongVotes}/${state.maxWrongVotes}`;

    const qBanner = document.getElementById('quarantine-banner');
    if (me.quarantinedRem > 0) {
      qBanner.classList.remove('hidden');
      document.getElementById('quarantine-timer').textContent = me.quarantinedRem;
    } else {
      qBanner.classList.add('hidden');
    }

    const alerts = [];
    if (state.bioCollapseRem > 0) {
      alerts.push({
        tone: 'danger',
        text: `🚨 TAM SALGIN ÇÖKÜŞÜ: ${state.bioCollapseRem} sn! Revirde arının veya Acil Toplantı çağırın!`
      });
    } else if (state.bioWarningLevel === 1) {
      alerts.push({
        tone: 'warn',
        text: '☣️ BİYOLOJİK UYARI: İstasyonda yüksek enfeksiyon yayılımı tespit edildi! Revirde taranın!'
      });
    }

    if (state.crisis) {
      if (state.crisis.type === 'lights') {
        alerts.push({ tone: 'warn', text: '🌑 ELEKTRİK KESİNTİSİ! Elektrik Santralindeki Şalter Panelini onarın!' });
      } else {
        alerts.push({ tone: 'danger', text: '☢️ REAKTÖR AŞIRI YÜKLENİYOR! Reaktör Soğutma Vanasını acilen onarın!' });
      }
    }

    const revealedViruses = state.viruses.filter(v => v.revealed);
    const hiddenWarningViruses = state.viruses.filter(v => v.warningOnly);
    for (const rv of revealedViruses) {
      alerts.push({ tone: 'danger', text: `🦠 AKTİF VİRÜS TESPİT EDİLDİ: ${rv.roomName}! Terminali imha edin!` });
    }
    if (hiddenWarningViruses.length > 0 && revealedViruses.length === 0) {
      alerts.push({ tone: 'warn', text: '⚠️ SİSTEM SIZINTISI: Bir odada gizli sabotaj virüsü çalışıyor!' });
    }

    document.getElementById('hud-alerts').innerHTML = alerts
      .map(a => `<div class="alert-pill ${a.tone}">${escapeHtml(a.text)}</div>`)
      .join('');

    const nextTaskSig = JSON.stringify({ role: me.role, tasks: me.tasks });
    if (nextTaskSig !== sigTasks) {
      sigTasks = nextTaskSig;
      const ul = document.getElementById('hud-task-items');
      ul.innerHTML = me.tasks.map(t => {
        const meta = MAP.TASKS.find(x => x.id === t.id);
        const prefix = me.role === 'impostor' ? '(Sahte) ' : '';
        return `<li class="${t.completed ? 'done' : ''}">${t.completed ? '✅' : '⬜'} ${prefix}${meta.roomName}: ${meta.title}</li>`;
      }).join('');
    }

    renderContextualActionButtons();
  }

  let currentPrimaryAction = null;

  function renderContextualActionButtons() {
    const me = state.me;
    const buttons = [];
    currentPrimaryAction = null;

    if (state.phase !== 'playing' || me.quarantinedRem > 0) {
      if (sigActions !== 'empty') {
        sigActions = 'empty';
        document.getElementById('action-cluster').innerHTML = '';
      }
      return;
    }

    if (me.inVentId) {
      const curVent = MAP.VENTS.find(v => v.id === me.inVentId);
      if (curVent) {
        for (const tid of curVent.targets) {
          const targetVent = MAP.VENTS.find(v => v.id === tid);
          buttons.push({
            id: `hop_${tid}`,
            label: `➡️ ${targetVent.roomName}`,
            hint: 'Geçiş Yap',
            cls: 'imp',
            disabled: false,
            fn: () => send({ type: 'vent_action', action: 'hop', targetVentId: tid })
          });
        }
      }
      buttons.push({
        id: 'vent_exit',
        label: '⏫ HAVALANDIRMADAN ÇIK',
        hint: 'Tuş: V',
        cls: 'primary',
        disabled: false,
        fn: () => send({ type: 'vent_action', action: 'exit' })
      });
    } else {
      if (state.crisis) {
        const panel = MAP.CRISIS_PANELS[state.crisis.type];
        if (panel && Math.hypot(me.x - panel.x, me.y - panel.y) <= 100) {
          const act = () => openCrisisRepairModal(state.crisis.type);
          currentPrimaryAction = act;
          buttons.push({ id: 'fix_crisis', label: '🔧 KRİZİ ONAR', hint: 'Tuş: E', cls: 'warn', disabled: false, fn: act });
        }
      }

      const defusable = state.viruses.find(v => v.canDefuse);
      if (defusable) {
        const act = () => openVirusDefuseModal();
        if (!currentPrimaryAction) currentPrimaryAction = act;
        buttons.push({ id: 'defuse_virus', label: '🛡️ VİRÜSÜ İMHA ET', hint: 'Tuş: E', cls: 'warn', disabled: false, fn: act });
      }

      const nearTaskEntry = me.tasks.find(t => {
        if (t.completed) return false;
        const meta = MAP.TASKS.find(m => m.id === t.id);
        return meta && Math.hypot(me.x - meta.x, me.y - meta.y) <= 100;
      });
      if (nearTaskEntry) {
        const meta = MAP.TASKS.find(m => m.id === nearTaskEntry.id);
        const act = () => openTaskModal(meta);
        if (!currentPrimaryAction) currentPrimaryAction = act;
        buttons.push({
          id: 'do_task',
          label: me.role === 'impostor' ? '🎭 SAHTE GÖREV' : '🛠️ GÖREV YAP',
          hint: `${meta.roomName} (E)`,
          cls: 'primary',
          disabled: false,
          fn: act
        });
      }

      if (Math.hypot(me.x - MAP.BIO_SCANNER.x, me.y - MAP.BIO_SCANNER.y) <= 100) {
        const cd = me.cooldowns.scan;
        const cureCd = me.cooldowns.cureStation;
        const act = () => send({ type: 'scan_bio' });
        if (!currentPrimaryAction && cd === 0) currentPrimaryAction = act;
        buttons.push({
          id: 'bio_scan',
          label: cd > 0 ? `🧪 TARAMA (${cd}s)` : '🧪 BİYO-TARAMA',
          hint: cureCd > 0 ? `Arındırma Şarj: ${cureCd}s` : 'Arındırma Hazır (E)',
          cls: 'primary',
          disabled: cd > 0,
          fn: act
        });
      }

      if (Math.hypot(me.x - MAP.CCTV_TERMINAL.x, me.y - MAP.CCTV_TERMINAL.y) <= 100) {
        const act = () => openCctvModal();
        if (!currentPrimaryAction) currentPrimaryAction = act;
        buttons.push({ id: 'open_cctv', label: '📹 KAMERALAR', hint: 'Tuş: E', cls: 'primary', disabled: false, fn: act });
      }

      if (Math.hypot(me.x - MAP.MOTION_TERMINAL.x, me.y - MAP.MOTION_TERMINAL.y) <= 100) {
        const act = () => openSensorLogsModal();
        if (!currentPrimaryAction) currentPrimaryAction = act;
        buttons.push({ id: 'open_sensors', label: '📡 SENSÖR KAYDI', hint: 'Tuş: E', cls: 'primary', disabled: false, fn: act });
      }

      if (Math.hypot(me.x - MAP.EMERGENCY_BUTTON.x, me.y - MAP.EMERGENCY_BUTTON.y) <= 105) {
        const emCd = state.bioCollapseRem > 0 ? 0 : me.cooldowns.emergency;
        const canPress = state.bioCollapseRem > 0 || (me.hasEmergencyBtn && emCd === 0);
        const act = () => send({ type: 'call_meeting' });
        if (!currentPrimaryAction && canPress) currentPrimaryAction = act;
        buttons.push({
          id: 'call_meeting',
          label: emCd > 0 ? `🚨 TOPLANTI (${emCd}s)` : '🚨 ACİL TOPLANTI',
          hint: me.hasEmergencyBtn ? 'Tuş: E' : 'Hakkın Bitti',
          cls: 'warn',
          disabled: !canPress,
          fn: act
        });
      }

      if (me.role === 'impostor') {
        const hasCleanTarget = state.players.some(p =>
          p.id !== me.id &&
          p.visible &&
          p.quarantinedRem === 0 &&
          p.infectionView === 'clean' &&
          Math.hypot(p.x - me.x, p.y - me.y) <= 122
        );
        const infCd = me.cooldowns.infect;
        buttons.push({
          id: 'imp_infect',
          label: infCd > 0 ? `🦠 ENFEKTE (${infCd}s)` : '🦠 ENFEKTE ET',
          hint: 'Tuş: Q',
          cls: 'imp',
          disabled: infCd > 0 || !hasCleanTarget,
          fn: () => send({ type: 'infect_target' })
        });

        const nearVNode = MAP.VIRUS_NODES.find(
          n => Math.hypot(n.x - me.x, n.y - me.y) <= 98 &&
               !state.viruses.some(v => v.nodeId === n.id)
        );
        const virCd = me.cooldowns.virus;
        if (nearVNode) {
          buttons.push({
            id: 'imp_virus',
            label: virCd > 0 ? `💣 VİRÜS (${virCd}s)` : '💣 VİRÜS KUR',
            hint: 'Tuş: F',
            cls: 'imp',
            disabled: virCd > 0,
            fn: () => send({ type: 'plant_virus' })
          });
        }

        const nearVent = MAP.VENTS.find(v => Math.hypot(v.x - me.x, v.y - me.y) <= 85);
        const ventCd = me.cooldowns.vent;
        if (nearVent) {
          buttons.push({
            id: 'imp_vent',
            label: ventCd > 0 ? `🕳️ VENT (${ventCd}s)` : '🕳️ GİZLEN (VENT)',
            hint: 'Tuş: V',
            cls: 'imp',
            disabled: ventCd > 0,
            fn: () => send({ type: 'vent_action', action: 'enter' })
          });
        }

        const criCd = me.cooldowns.crisis;
        const crisisLocked = Boolean(state.crisis) || criCd > 0;
        buttons.push({
          id: 'imp_lights',
          label: criCd > 0 ? `🌑 IŞIK KES (${criCd}s)` : '🌑 IŞIKLARI KES',
          hint: 'Sabotaj',
          cls: 'imp',
          disabled: crisisLocked,
          fn: () => send({ type: 'trigger_crisis', crisisType: 'lights' })
        });
        buttons.push({
          id: 'imp_reactor',
          label: criCd > 0 ? `☢️ REAKTÖR (${criCd}s)` : '☢️ REAKTÖR KRİZİ',
          hint: 'Sabotaj',
          cls: 'imp',
          disabled: crisisLocked,
          fn: () => send({ type: 'trigger_crisis', crisisType: 'reactor' })
        });
      }
    }

    const nextSig = JSON.stringify(buttons.map(b => [b.id, b.label, b.hint, b.disabled]));
    if (nextSig !== sigActions) {
      sigActions = nextSig;
      const cluster = document.getElementById('action-cluster');
      cluster.innerHTML = '';
      for (const b of buttons) {
        const el = document.createElement('button');
        el.className = `act-btn ${b.cls}`;
        el.disabled = b.disabled;
        el.innerHTML = `<span>${escapeHtml(b.label)}</span><span class="key-hint">${escapeHtml(b.hint)}</span>`;
        el.addEventListener('click', () => {
          playSfx('click');
          b.fn();
        });
        cluster.appendChild(el);
      }
    }
  }

  // ==========================================================================
  // INTERACTIVE MODALS (MINI-GAMES, CCTV, SENSOR LOGS, MINIMAP)
  // ==========================================================================
  const modalOverlay = document.getElementById('overlay-modal');
  const modalTitle = document.getElementById('modal-title');
  const modalBody = document.getElementById('modal-body');

  function closeModal() {
    if (activeModalType === 'cctv') {
      send({ type: 'toggle_cctv', open: false });
    }
    activeModalType = null;
    modalOverlay.classList.add('hidden');
    modalBody.innerHTML = '';
  }

  document.getElementById('btn-modal-close').addEventListener('click', () => {
    playSfx('click');
    closeModal();
  });

  function openTaskModal(taskMeta) {
    activeModalType = 'task';
    modalTitle.textContent = `🛠️ ${taskMeta.roomName} — ${taskMeta.title}`;
    modalOverlay.classList.remove('hidden');
    modalBody.innerHTML = '';

    const finishTask = () => {
      playSfx('task');
      send({ type: 'complete_task', taskId: taskMeta.id });
      closeModal();
    };

    if (taskMeta.type === 'keypad') {
      const code = String(Math.floor(1000 + Math.random() * 9000));
      let typed = '';
      modalBody.innerHTML = `
        <p class="muted" style="margin-bottom:10px">Güvenlik kodunu panele girin:</p>
        <div class="mg-Keypad-badge">${code}</div>
        <div id="kp-screen" class="mg-keypad-screen"></div>
        <div id="kp-grid" class="mg-keypad-grid"></div>
      `;
      const screenEl = document.getElementById('kp-screen');
      const gridEl = document.getElementById('kp-grid');
      const keys = ['1','2','3','4','5','6','7','8','9','C','0','✓'];
      for (const k of keys) {
        const btn = document.createElement('button');
        btn.textContent = k;
        btn.addEventListener('click', () => {
          playSfx('click');
          if (k === 'C') typed = '';
          else if (k === '✓') {
            if (typed === code) finishTask();
            else typed = '';
          } else if (typed.length < 4) {
            typed += k;
            if (typed === code) setTimeout(finishTask, 160);
          }
          screenEl.textContent = typed;
        });
        gridEl.appendChild(btn);
      }
    } else if (taskMeta.type === 'wires') {
      const colors = [
        { id: 'r', name: 'KIRMIZI HAT', bg: '#ef4444' },
        { id: 'b', name: 'MAVİ HAT', bg: '#3b82f6' },
        { id: 'y', name: 'SARI HAT', bg: '#eab308' },
        { id: 'g', name: 'YEŞİL HAT', bg: '#22c55e' }
      ];
      const rightOrder = [...colors].sort(() => Math.random() - 0.5);
      let pickedLeft = null;
      const matched = new Set();

      const renderWires = () => {
        modalBody.innerHTML = `
          <p class="muted" style="margin-bottom:10px">Soldaki güç hattına, ardından sağdaki eşleşen porta dokunun:</p>
          <div class="wires-board">
            <div class="wires-col" id="w-left"></div>
            <div class="wires-col" id="w-right"></div>
          </div>
        `;
        const lCol = document.getElementById('w-left');
        const rCol = document.getElementById('w-right');

        for (const c of colors) {
          const b = document.createElement('div');
          b.className = `wire-node ${pickedLeft === c.id ? 'active' : ''} ${matched.has(c.id) ? 'done' : ''}`;
          b.style.background = c.bg;
          b.textContent = c.name;
          b.addEventListener('click', () => {
            if (matched.has(c.id)) return;
            playSfx('click');
            pickedLeft = c.id;
            renderWires();
          });
          lCol.appendChild(b);
        }

        for (const c of rightOrder) {
          const b = document.createElement('div');
          b.className = `wire-node ${matched.has(c.id) ? 'done' : ''}`;
          b.style.background = c.bg;
          b.textContent = matched.has(c.id) ? '✓ BAĞLANDI' : 'PORT';
          b.addEventListener('click', () => {
            if (matched.has(c.id) || !pickedLeft) return;
            if (pickedLeft === c.id) {
              playSfx('click');
              matched.add(c.id);
              pickedLeft = null;
              if (matched.size === colors.length) finishTask();
              else renderWires();
            } else {
              playSfx('alert');
              pickedLeft = null;
              renderWires();
            }
          });
          rCol.appendChild(b);
        }
      };
      renderWires();
    } else if (taskMeta.type === 'hold') {
      let pct = 0;
      let holding = false;
      modalBody.innerHTML = `
        <p class="muted" style="margin-bottom:14px">Basınç %100 olana kadar butona basılı tutun:</p>
        <div class="progress-track" style="height:24px;margin-bottom:16px">
          <div id="hold-bar" class="progress-fill fill-crew" style="width:0%;transition:none"></div>
        </div>
        <button id="btn-hold-act" class="btn btn-primary btn-lg">⚡ BASILI TUT (%0)</button>
      `;
      const bar = document.getElementById('hold-bar');
      const btn = document.getElementById('btn-hold-act');

      const startHold = (e) => { e.preventDefault(); holding = true; playSfx('click'); };
      const stopHold = () => { holding = false; };
      btn.addEventListener('pointerdown', startHold);
      window.addEventListener('pointerup', stopHold);

      const timer = setInterval(() => {
        if (activeModalType !== 'task') {
          window.removeEventListener('pointerup', stopHold);
          clearInterval(timer);
          return;
        }
        if (holding) pct = Math.min(100, pct + 3.2);
        else pct = Math.max(0, pct - 1.5);
        bar.style.width = `${pct}%`;
        btn.textContent = `⚡ BASILI TUT (%${Math.round(pct)})`;
        if (pct >= 100) {
          window.removeEventListener('pointerup', stopHold);
          clearInterval(timer);
          finishTask();
        }
      }, 50);
    } else if (taskMeta.type === 'slider') {
      const targetVal = Math.floor(20 + Math.random() * 65);
      modalBody.innerHTML = `
        <p class="muted" style="margin-bottom:12px">Frekans sürgüsünü hedef değere hizalayın:</p>
        <div style="font-size:20px;font-weight:800;margin-bottom:10px">
          Hedef: <span style="color:#4ade80">${targetVal} Hz</span> &nbsp;|&nbsp; Şu An: <span id="sl-cur" style="color:#38bdf8">5 Hz</span>
        </div>
        <input id="sl-range" type="range" min="0" max="100" value="5" style="width:88%;height:34px;cursor:pointer" />
        <div style="margin-top:14px">
          <button id="btn-sl-lock" class="btn btn-primary" disabled>FREKANSI KİLİTLE</button>
        </div>
      `;
      const rng = document.getElementById('sl-range');
      const cur = document.getElementById('sl-cur');
      const lockBtn = document.getElementById('btn-sl-lock');
      rng.addEventListener('input', () => {
        const v = Number(rng.value);
        cur.textContent = `${v} Hz`;
        lockBtn.disabled = Math.abs(v - targetVal) > 3;
      });
      lockBtn.addEventListener('click', finishTask);
    } else {
      const anomalyIdx = Math.floor(Math.random() * 4);
      modalBody.innerHTML = `
        <p class="muted" style="margin-bottom:14px">Anormal reaksiyon gösteren (kırmızı/bozuk) numune tüpünü seçin:</p>
        <div id="vials-row" style="display:flex;justify-content:center;gap:14px"></div>
      `;
      const row = document.getElementById('vials-row');
      for (let i = 0; i < 4; i++) {
        const isBad = i === anomalyIdx;
        const b = document.createElement('button');
        b.style.cssText = `width:64px;height:110px;border-radius:12px 12px 26px 26px;border:2px solid #94a3b8;cursor:pointer;background:${isBad ? 'linear-gradient(180deg,#1e293b 30%,#f43f5e 100%)' : 'linear-gradient(180deg,#1e293b 30%,#2dd4bf 100%)'};color:#fff;font-weight:800`;
        b.textContent = isBad ? '☣️' : '🧪';
        b.addEventListener('click', () => {
          if (isBad) finishTask();
          else playSfx('alert');
        });
        row.appendChild(b);
      }
    }
  }

  function openCrisisRepairModal(crisisType) {
    activeModalType = 'crisis';
    modalTitle.textContent = crisisType === 'lights' ? '⚡ Şalter Paneli (Işık Tamiri)' : '☢️ Reaktör Acil Soğutma';
    modalOverlay.classList.remove('hidden');

    const states = [false, false, false, false];
    const renderSwitches = () => {
      modalBody.innerHTML = `
        <p class="muted" style="margin-bottom:14px">${crisisType === 'lights' ? 'Tüm sigorta şalterlerini AKTİF konuma getirin:' : '4 Soğutma vanasını sırayla açarak çekirdeği dengeleyin:'}</p>
        <div id="sw-grid" style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;max-width:300px;margin:0 auto"></div>
      `;
      const g = document.getElementById('sw-grid');
      states.forEach((on, idx) => {
        const b = document.createElement('button');
        b.className = `btn ${on ? 'btn-primary' : 'btn-danger'}`;
        b.style.padding = '16px';
        b.textContent = on ? `✓ ÜNİTE ${idx + 1} AÇIK` : `✕ ÜNİTE ${idx + 1} KAPALI`;
        b.addEventListener('click', () => {
          playSfx('click');
          states[idx] = !states[idx];
          if (states.every(Boolean)) {
            playSfx('task');
            send({ type: 'fix_crisis' });
            closeModal();
          } else {
            renderSwitches();
          }
        });
        g.appendChild(b);
      });
    };
    renderSwitches();
  }

  function openVirusDefuseModal() {
    activeModalType = 'defuse';
    modalTitle.textContent = '🛡️ Gizli Sabotaj Virüsü İmhası';
    modalOverlay.classList.remove('hidden');

    let purged = 0;
    modalBody.innerHTML = `
      <p class="muted" style="margin-bottom:14px">3 Zararlı kod çekirdeğine dokunarak terminali temizleyin:</p>
      <div id="purge-row" style="display:flex;justify-content:center;gap:12px"></div>
    `;
    const row = document.getElementById('purge-row');
    for (let i = 0; i < 3; i++) {
      const b = document.createElement('button');
      b.className = 'btn btn-danger';
      b.style.padding = '18px 20px';
      b.textContent = `🦠 KOD #${i + 1}`;
      b.addEventListener('click', () => {
        if (b.disabled) return;
        playSfx('click');
        b.disabled = true;
        b.className = 'btn btn-secondary';
        b.textContent = '✓ TEMİZ';
        purged++;
        if (purged >= 3) {
          playSfx('task');
          send({ type: 'defuse_virus' });
          closeModal();
        }
      });
      row.appendChild(b);
    }
  }

  function openCctvModal() {
    activeModalType = 'cctv';
    send({ type: 'toggle_cctv', open: true });
    modalTitle.textContent = '📹 İstasyon Güvenlik Kameraları (Canlı)';
    modalOverlay.classList.remove('hidden');

    modalBody.innerHTML = `
      <div class="cctv-grid">
        ${MAP.CAMERAS.map((c, idx) => `
          <div class="cctv-cell">
            <div class="cctv-label">${escapeHtml(c.name)}</div>
            <canvas id="cctv-canv-${idx}" width="240" height="155" style="width:100%;display:block"></canvas>
          </div>
        `).join('')}
      </div>
      <p class="muted" style="margin-top:8px;font-size:11.5px">Not: Kameralar izlenirken koridorlardaki kamera ışıkları kırmızı yanıp söner.</p>
    `;
  }

  function openSensorLogsModal() {
    activeModalType = 'sensors';
    modalTitle.textContent = '📡 Navigasyon Hareket & Biyo-İz Sensör Kaydı';
    modalOverlay.classList.remove('hidden');
    updateSensorLogsModalContent();
  }

  function updateSensorLogsModalContent() {
    if (activeModalType !== 'sensors' || !state) return;
    if (!state.sensorLogs || state.sensorLogs.length === 0) {
      modalBody.innerHTML = '<p class="muted" style="padding:20px">Henüz koridor sensörlerinden geçiş kaydı yok.</p>';
      return;
    }
    modalBody.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;text-align:left">
        ${state.sensorLogs.map(l => `
          <div style="padding:10px 12px;border-radius:10px;background:#1e293b;border:1px solid ${l.bioTrace ? '#f59e0b' : 'rgba(148,163,184,0.2)'};display:flex;justify-content:space-between;align-items:center">
            <div>
              <strong>${escapeHtml(l.sensorName)}</strong>
              ${l.bioTrace ? '<span style="margin-left:6px;color:#fbbf24;font-size:11.5px;font-weight:800">[☣️ BİYO-İZ TESPİT EDİLDİ]</span>' : ''}
            </div>
            <span class="muted">${l.agoSec} sn önce</span>
          </div>
        `).join('')}
      </div>
      <p class="muted" style="margin-top:10px;font-size:11.5px">Biyo-İz uyarısı, aktif enfekte bir mürettebat geçtikten 4 sn sonra düşer (isim gizlidir).</p>
    `;
  }

  function openMinimapModal() {
    activeModalType = 'minimap';
    modalTitle.textContent = '🗺️ KARANTİNA-4 İstasyon Haritası';
    modalOverlay.classList.remove('hidden');
    modalBody.innerHTML = `
      <canvas id="minimap-canvas" width="520" height="352" style="width:100%;border-radius:10px;background:#060a14;border:1px solid #334155"></canvas>
      <div style="display:flex;justify-content:center;gap:14px;font-size:11.5px;margin-top:8px;color:#cbd5e1">
        <span>🔵 Konumun</span>
        <span>🟡 Görevlerin</span>
        <span>🧪 Revir Tarayıcı</span>
        <span>🔴 Kriz / Virüs</span>
      </div>
    `;
  }

  // ==========================================================================
  // MEETING & END SCREEN
  // ==========================================================================
  document.getElementById('btn-vote-skip').addEventListener('click', () => {
    playSfx('click');
    send({ type: 'cast_vote', targetId: 'skip' });
  });

  function renderMeetingUI() {
    const m = state.meeting;
    if (!m) return;

    document.getElementById('meeting-title').textContent =
      m.suddenDeathBio ? '☣️ SON ŞANS TOPLANTISI!' : '🚨 ACİL TOPLANTI';
    document.getElementById('meeting-reason').textContent = m.reason;
    document.getElementById('meeting-timer').textContent = m.remSec;

    const skipBtn = document.getElementById('btn-vote-skip');
    skipBtn.disabled = Boolean(m.myVote) || state.phase === 'vote_reveal';
    skipBtn.textContent = m.myVote === 'skip'
      ? '✓ PAS GEÇİLDİ (Diğerleri Bekleniyor)'
      : '🏳️ PAS GEÇ (Kimseyi Karantinaya Alma)';

    const revBox = document.getElementById('vote-reveal-box');
    if (m.result) {
      revBox.classList.remove('hidden');
      document.getElementById('vote-reveal-headline').textContent = m.result.headline;
      document.getElementById('vote-reveal-subtext').textContent = m.result.subtext;
    } else {
      revBox.classList.add('hidden');
    }

    const cardSig = JSON.stringify({
      phase: state.phase,
      myVote: m.myVote,
      counts: m.result?.counts,
      players: state.players.map(p => [p.id, p.name, p.hasVoted, p.quarantinedRem])
    });

    if (cardSig !== sigMeetingCards) {
      sigMeetingCards = cardSig;
      const wrap = document.getElementById('meeting-players');
      wrap.innerHTML = '';

      for (const p of state.players) {
        const card = document.createElement('div');
        card.className = `vote-card ${m.myVote === p.id ? 'selected' : ''}`;
        const qTag = p.quarantinedRem > 0 ? '<span style="color:#67e8f9;font-size:11px">🔒 Karantinada</span>' : '';
        const vTag = p.hasVoted ? '<span class="voted-tag">OY VERDİ</span>' : '';
        const countBadge = m.result ? `<strong style="font-size:15px;color:#fde047">${m.result.counts[p.id] || 0} Oy</strong>` : '';

        card.innerHTML = `
          <div class="vote-info">
            <div class="suit-dot" style="background:${p.colorHex}"></div>
            <div>
              <div style="font-weight:700;font-size:13.5px">${escapeHtml(p.name)} ${p.id === myId ? '(Sen)' : ''}</div>
              <div style="display:flex;gap:6px;align-items:center">${vTag}${qTag}</div>
            </div>
          </div>
          <div class="vote-act">${countBadge}</div>
        `;

        if (!m.result && !m.myVote && p.id !== myId) {
          const btn = document.createElement('button');
          btn.className = 'btn btn-danger btn-xs';
          btn.textContent = 'SUÇLA';
          btn.addEventListener('click', () => {
            playSfx('click');
            send({ type: 'cast_vote', targetId: p.id });
          });
          card.querySelector('.vote-act').appendChild(btn);
        }
        wrap.appendChild(card);
      }
    }
  }

  function renderEndUI() {
    const w = state.winner;
    if (!w) return;
    const isCrewWin = w.team === 'crew';
    const title = document.getElementById('end-title');
    title.textContent = isCrewWin ? '🎉 MASUMLAR KAZANDI!' : '☣️ HAİN KAZANDI!';
    title.style.color = isCrewWin ? '#38bdf8' : '#f43f5e';

    document.getElementById('end-reason').textContent = w.reason;
    document.getElementById('end-impostor-reveal').innerHTML =
      `Gizli Hain: <strong style="color:#fda4af">${escapeHtml(w.impostorName)}</strong>`;

    document.getElementById('end-roster').innerHTML = state.players.map(p => `
      <div class="player-chip">
        <div class="suit-dot" style="background:${p.colorHex}"></div>
        <div style="text-align:left">
          <div style="font-size:13px;font-weight:700">${escapeHtml(p.name)}</div>
          <div style="font-size:11px;color:${p.role === 'impostor' ? '#fda4af' : '#7dd3fc'}">
            ${p.role === 'impostor' ? '🦠 HAİN' : '👨‍🚀 MASUM'}
          </div>
        </div>
      </div>
    `).join('');

    const isHost = state.hostId === myId;
    document.getElementById('btn-return-lobby').classList.toggle('hidden', !isHost);
    document.getElementById('end-wait-host').classList.toggle('hidden', isHost);
  }

  // ==========================================================================
  // KEYBOARD & VIRTUAL JOYSTICK INPUT
  // ==========================================================================
  const keys = new Set();
  let joyDx = 0;
  let joyDy = 0;
  let lastSentDx = 0;
  let lastSentDy = 0;

  function isTypingInInput() {
    const el = document.activeElement;
    return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
  }

  window.addEventListener('keydown', (e) => {
    if (isTypingInInput()) return;
    const k = e.key.toLowerCase();

    if (['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright'].includes(k)) {
      keys.add(k);
    } else if (k === 'e' || k === ' ') {
      if (activeModalType) return;
      if (currentPrimaryAction) {
        e.preventDefault();
        playSfx('click');
        currentPrimaryAction();
      }
    } else if (k === 'q') {
      if (state?.me?.role === 'impostor') send({ type: 'infect_target' });
    } else if (k === 'f') {
      if (state?.me?.role === 'impostor') send({ type: 'plant_virus' });
    } else if (k === 'v') {
      if (state?.me?.role === 'impostor') {
        send({ type: 'vent_action', action: state.me.inVentId ? 'exit' : 'enter' });
      }
    } else if (k === 'm') {
      if (activeModalType === 'minimap') closeModal();
      else if (state?.phase === 'playing') openMinimapModal();
    } else if (k === 'escape') {
      if (activeModalType) closeModal();
    }
  });

  window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
  window.addEventListener('blur', () => keys.clear());

  const joyZone = document.getElementById('joystick-zone');
  const joyKnob = document.getElementById('joystick-knob');
  let joyPointerId = null;

  joyZone.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    ensureAudio();
    joyPointerId = e.pointerId;
    joyZone.setPointerCapture(e.pointerId);
    updateJoystick(e);
  });

  joyZone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== joyPointerId) return;
    updateJoystick(e);
  });

  const resetJoystick = (e) => {
    if (e.pointerId !== joyPointerId) return;
    joyPointerId = null;
    joyDx = 0;
    joyDy = 0;
    joyKnob.style.transform = 'translate(0px, 0px)';
  };
  joyZone.addEventListener('pointerup', resetJoystick);
  joyZone.addEventListener('pointercancel', resetJoystick);

  function updateJoystick(e) {
    const rect = joyZone.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const maxR = 42;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    joyDx = dx / maxR;
    joyDy = dy / maxR;
  }

  setInterval(() => {
    if (!state || state.phase !== 'playing') return;
    let dx = joyDx;
    let dy = joyDy;

    if (!activeModalType || activeModalType === 'minimap') {
      if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
      if (keys.has('d') || keys.has('arrowright')) dx += 1;
      if (keys.has('w') || keys.has('arrowup')) dy -= 1;
      if (keys.has('s') || keys.has('arrowdown')) dy += 1;
    } else {
      dx = 0;
      dy = 0;
    }

    const mag = Math.hypot(dx, dy);
    if (mag > 1) {
      dx /= mag;
      dy /= mag;
    }

    if (Math.abs(dx - lastSentDx) > 0.02 || Math.abs(dy - lastSentDy) > 0.02) {
      lastSentDx = dx;
      lastSentDy = dy;
      send({ type: 'input', dx: Number(dx.toFixed(3)), dy: Number(dy.toFixed(3)) });
    }
  }, 33);

  // ==========================================================================
  // 60FPS HTML5 CANVAS ENGINE + DYNAMIC 2D WALL SHADOW FOG-OF-WAR
  // ==========================================================================
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');
  const lightCanvas = document.createElement('canvas');
  const lightCtx = lightCanvas.getContext('2d');

  function resizeCanvas() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    lightCanvas.width = Math.max(1, Math.floor(window.innerWidth * 0.5));
    lightCanvas.height = Math.max(1, Math.floor(window.innerHeight * 0.5));
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  let camX = 1120;
  let camY = 380;

  function renderFrame(ts) {
    requestAnimationFrame(renderFrame);
    if (!state || state.phase === 'lobby') return;

    if (activeModalType === 'sensors') updateSensorLogsModalContent();

    const W = canvas.width;
    const H = canvas.height;
    const mePos = renderPos.get(myId) || { x: state.me.x, y: state.me.y, walkPhase: 0 };

    for (const p of state.players) {
      if (!p.visible || p.x === null) continue;
      const rp = renderPos.get(p.id);
      if (!rp) continue;
      const dx = p.x - rp.x;
      const dy = p.y - rp.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 260) {
        rp.x = p.x;
        rp.y = p.y;
      } else {
        rp.x += dx * 0.28;
        rp.y += dy * 0.28;
      }
      if (dist > 0.8) rp.walkPhase += 0.24;
    }

    camX += (mePos.x - camX) * 0.18;
    camY += (mePos.y - camY) * 0.18;

    const offsetX = Math.round(W / 2 - camX);
    const offsetY = Math.round(H / 2 - camY);

    ctx.fillStyle = '#04070f';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(offsetX, offsetY);

    drawStationFloors(ctx);
    drawStationProps(ctx, ts);

    const sortedPlayers = [...state.players]
      .filter(p => p.visible && renderPos.has(p.id))
      .sort((a, b) => renderPos.get(a.id).y - renderPos.get(b.id).y);

    for (const p of sortedPlayers) {
      const rp = renderPos.get(p.id);
      drawAstronaut(ctx, p, rp.x, rp.y, rp.walkPhase);
    }

    ctx.restore();

    drawFogOfWar(W, H, mePos.x, mePos.y, offsetX, offsetY, state.me.visionRadius);

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.font = '700 13px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    for (const r of MAP.ROOMS) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.fillText(r.name, r.cx, r.y + 22);
    }
    ctx.restore();

    if (activeModalType === 'cctv') renderLiveCctvFeeds(ts);
    if (activeModalType === 'minimap') renderMinimapCanvas(ts);
  }

  function drawStationFloors(c) {
    for (const cor of MAP.CORRIDORS) {
      c.fillStyle = '#141d2e';
      c.fillRect(cor.tx * MAP.TILE, cor.ty * MAP.TILE, cor.tw * MAP.TILE, cor.th * MAP.TILE);
    }

    for (const r of MAP.ROOMS) {
      c.fillStyle = r.color;
      c.fillRect(r.x, r.y, r.w, r.h);
      c.strokeStyle = r.accent + '44';
      c.lineWidth = 2;
      c.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
    }

    c.strokeStyle = 'rgba(148, 163, 184, 0.06)';
    c.lineWidth = 1;
    c.beginPath();
    for (let x = 0; x <= MAP.WIDTH; x += MAP.TILE) {
      c.moveTo(x, 0);
      c.lineTo(x, MAP.HEIGHT);
    }
    for (let y = 0; y <= MAP.HEIGHT; y += MAP.TILE) {
      c.moveTo(0, y);
      c.lineTo(MAP.WIDTH, y);
    }
    c.stroke();

    for (const p of MAP.PILLARS) {
      c.fillStyle = '#090e1a';
      c.fillRect(p.tx * MAP.TILE, p.ty * MAP.TILE, p.tw * MAP.TILE, p.th * MAP.TILE);
      c.strokeStyle = '#334155';
      c.lineWidth = 2;
      c.strokeRect(p.tx * MAP.TILE, p.ty * MAP.TILE, p.tw * MAP.TILE, p.th * MAP.TILE);
    }

    c.strokeStyle = '#475569';
    c.lineWidth = 4;
    c.beginPath();
    for (const seg of MAP.WALL_SEGMENTS) {
      c.moveTo(seg.x1, seg.y1);
      c.lineTo(seg.x2, seg.y2);
    }
    c.stroke();
  }

  function drawStationProps(c, ts) {
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.006);

    for (const gz of MAP.FOOTPRINT_ZONES) {
      c.fillStyle = 'rgba(15, 23, 42, 0.75)';
      c.beginPath();
      c.arc(gz.x, gz.y, 32, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#475569';
      c.lineWidth = 2;
      c.stroke();
    }

    for (const fp of state.footprints) {
      c.save();
      c.translate(fp.x, fp.y);
      c.rotate(fp.angle);
      c.fillStyle = `rgba(148, 163, 184, ${fp.alpha * 0.55})`;
      c.beginPath();
      c.ellipse(0, -4, 5, 2.6, 0, 0, Math.PI * 2);
      c.ellipse(4, 4, 5, 2.6, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    const qp = MAP.QUARANTINE_POD;
    c.fillStyle = 'rgba(6, 182, 212, 0.12)';
    c.fillRect(qp.x, qp.y, qp.w, qp.h);
    c.strokeStyle = 'rgba(103, 232, 249, 0.65)';
    c.lineWidth = 3;
    c.strokeRect(qp.x, qp.y, qp.w, qp.h);
    c.fillStyle = '#67e8f9';
    c.font = '700 11px sans-serif';
    c.textAlign = 'center';
    c.fillText('KARANTİNA KAPSÜLÜ', qp.cx, qp.y - 5);

    const eb = MAP.EMERGENCY_BUTTON;
    c.fillStyle = '#1e293b';
    c.beginPath();
    c.arc(eb.x, eb.y, 44, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#64748b';
    c.lineWidth = 3;
    c.stroke();
    c.fillStyle = '#ef4444';
    c.beginPath();
    c.arc(eb.x, eb.y, 16, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#cbd5e1';
    c.font = '700 11px sans-serif';
    c.fillText('ACİL TOPLANTI', eb.x, eb.y + 58);

    const bs = MAP.BIO_SCANNER;
    const scanActive = state.scannerPulseActive;
    c.fillStyle = scanActive ? 'rgba(45, 212, 191, 0.4)' : 'rgba(45, 212, 191, 0.14)';
    c.beginPath();
    c.arc(bs.x, bs.y, scanActive ? 38 + pulse * 8 : 34, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#2dd4bf';
    c.lineWidth = scanActive ? 4 : 2;
    c.stroke();
    c.fillStyle = '#5eead4';
    c.fillText('🧪 BİYO-TARAYICI', bs.x, bs.y + 48);

    const cctv = MAP.CCTV_TERMINAL;
    c.fillStyle = '#312e81';
    c.fillRect(cctv.x - 24, cctv.y - 16, 48, 32);
    c.strokeStyle = '#a78bfa';
    c.strokeRect(cctv.x - 24, cctv.y - 16, 48, 32);
    c.fillStyle = '#c4b5fd';
    c.fillText('📹 KAMERALAR', cctv.x, cctv.y + 32);

    const mt = MAP.MOTION_TERMINAL;
    c.fillStyle = '#1e3a8a';
    c.fillRect(mt.x - 24, mt.y - 16, 48, 32);
    c.strokeStyle = '#60a5fa';
    c.strokeRect(mt.x - 24, mt.y - 16, 48, 32);
    c.fillStyle = '#93c5fd';
    c.fillText('📡 SENSÖR KAYDI', mt.x, mt.y + 32);

    for (const cam of MAP.CAMERAS) {
      c.fillStyle = '#334155';
      c.fillRect(cam.x - 8, cam.y - 8, 16, 16);
      if (state.cctvLedActive) {
        c.fillStyle = pulse > 0.4 ? '#ef4444' : '#7f1d1d';
        c.beginPath();
        c.arc(cam.x + 8, cam.y - 8, 5, 0, Math.PI * 2);
        c.fill();
      }
    }

    for (const sens of MAP.CORRIDOR_SENSORS) {
      const bioFlash = Boolean(state.sensorFlashes[sens.id]);
      c.strokeStyle = bioFlash ? `rgba(245, 158, 11, ${0.55 + pulse * 0.45})` : 'rgba(56, 189, 248, 0.25)';
      c.lineWidth = bioFlash ? 4 : 2;
      c.strokeRect(sens.x - sens.w / 2, sens.y - sens.h / 2, sens.w, sens.h);
      if (bioFlash) {
        c.fillStyle = '#fbbf24';
        c.fillText('☣️ BİYO-İZ!', sens.x, sens.y - sens.h / 2 - 6);
      }
    }

    for (const v of MAP.VENTS) {
      c.fillStyle = '#0f172a';
      c.fillRect(v.x - 20, v.y - 14, 40, 28);
      c.strokeStyle = state.me.role === 'impostor' ? '#fb7185' : '#475569';
      c.lineWidth = 2;
      c.strokeRect(v.x - 20, v.y - 14, 40, 28);
      for (let gx = -12; gx <= 12; gx += 8) {
        c.beginPath();
        c.moveTo(v.x + gx, v.y - 11);
        c.lineTo(v.x + gx, v.y + 11);
        c.stroke();
      }
    }

    for (const vn of MAP.VIRUS_NODES) {
      const activeV = state.viruses.find(v => v.nodeId === vn.id && v.revealed);
      c.fillStyle = activeV ? '#881337' : '#1e293b';
      c.fillRect(vn.x - 16, vn.y - 16, 32, 32);
      c.strokeStyle = activeV ? '#f43f5e' : '#64748b';
      c.lineWidth = activeV ? 3 : 1.5;
      c.strokeRect(vn.x - 16, vn.y - 16, 32, 32);

      if (activeV) {
        c.strokeStyle = `rgba(244, 63, 94, ${0.4 + pulse * 0.6})`;
        c.beginPath();
        c.arc(vn.x, vn.y, 26 + pulse * 10, 0, Math.PI * 2);
        c.stroke();
        c.fillStyle = '#fda4af';
        c.fillText('🦠 VİRÜS! İMHA ET', vn.x, vn.y - 24);
      }
    }

    if (state.crisis) {
      const cp = MAP.CRISIS_PANELS[state.crisis.type];
      if (cp) {
        c.fillStyle = `rgba(245, 158, 11, ${0.25 + pulse * 0.35})`;
        c.beginPath();
        c.arc(cp.x, cp.y, 32 + pulse * 8, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = '#fde047';
        c.fillText(`🔧 ${cp.label}`, cp.x, cp.y - 28);
      }
    }

    const myTaskIds = new Set(state.me.tasks.filter(t => !t.completed).map(t => t.id));
    for (const t of MAP.TASKS) {
      const isMine = myTaskIds.has(t.id);
      c.fillStyle = isMine ? `rgba(250, 204, 21, ${0.22 + pulse * 0.25})` : 'rgba(148, 163, 184, 0.1)';
      c.beginPath();
      c.arc(t.x, t.y, isMine ? 24 + pulse * 4 : 15, 0, Math.PI * 2);
      c.fill();

      c.fillStyle = isMine ? '#facc15' : '#475569';
      c.fillRect(t.x - 11, t.y - 11, 22, 22);
      if (isMine) {
        c.fillStyle = '#fef08a';
        c.fillText(`! ${t.title}`, t.x, t.y + 28);
      }
    }

    for (const cl of state.clues) {
      c.strokeStyle = '#38bdf8';
      c.lineWidth = 2;
      c.setLineDash([4, 4]);
      c.beginPath();
      c.arc(cl.x, cl.y, 26, 0, Math.PI * 2);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = '#7dd3fc';
      c.fillText(`🔍 ${cl.label} (~${cl.ageSec}s)`, cl.x, cl.y - 30);
    }
  }

  function drawAstronaut(c, p, x, y, walkPhase) {
    if (p.id === myId && state.me.inVentId) {
      c.strokeStyle = '#fb7185';
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, 22, 0, Math.PI * 2);
      c.stroke();
      return;
    }

    const bob = Math.sin(walkPhase) * 2.2;
    const dir = p.facing || 1;

    c.save();
    c.translate(x, y + bob);

    c.fillStyle = 'rgba(0, 0, 0, 0.42)';
    c.beginPath();
    c.ellipse(0, 18 - bob, 15, 6, 0, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = p.colorHex;
    c.strokeStyle = '#090d16';
    c.lineWidth = 2.5;
    c.beginPath();
    c.roundRect(dir > 0 ? -19 : 11, -9, 8, 19, 4);
    c.fill();
    c.stroke();

    c.fillStyle = p.colorHex;
    c.beginPath();
    c.roundRect(-13, -17, 26, 31, [13, 13, 6, 6]);
    c.fill();
    c.stroke();

    c.fillStyle = '#7dd3fc';
    c.beginPath();
    c.roundRect(dir > 0 ? -2 : -14, -12, 16, 10, 5);
    c.fill();
    c.stroke();

    c.fillStyle = '#e0f2fe';
    c.beginPath();
    c.roundRect(dir > 0 ? 3 : -10, -10, 7, 3.5, 2);
    c.fill();

    if (p.infectionView && p.infectionView !== 'clean' && p.id !== myId) {
      c.fillStyle = p.infectionView === 'infected' ? '#f43f5e' : '#f59e0b';
      c.font = '700 10.5px sans-serif';
      c.textAlign = 'center';
      c.fillText(p.infectionView === 'infected' ? '☣️ ENFEKTE' : '⏳ KULUÇKA', 0, -34);
    }

    c.font = '700 12px "Segoe UI", sans-serif';
    c.textAlign = 'center';
    c.fillStyle = 'rgba(4, 7, 15, 0.72)';
    const nw = c.measureText(p.name).width + 10;
    c.fillRect(-nw / 2, -31, nw, 15);
    c.fillStyle = p.id === myId ? '#fde047' : '#f8fafc';
    c.fillText(p.name, 0, -20);

    c.restore();
  }

  function drawFogOfWar(W, H, px, py, offsetX, offsetY, visionR) {
    const scale = 0.5;
    const lw = lightCanvas.width;
    const lh = lightCanvas.height;

    lightCtx.globalCompositeOperation = 'source-over';
    lightCtx.clearRect(0, 0, lw, lh);
    lightCtx.fillStyle = 'rgba(3, 6, 14, 0.94)';
    lightCtx.fillRect(0, 0, lw, lh);

    const sx = (px + offsetX) * scale;
    const sy = (py + offsetY) * scale;
    const sr = visionR * scale;

    lightCtx.globalCompositeOperation = 'destination-out';
    const grad = lightCtx.createRadialGradient(sx, sy, sr * 0.45, sx, sy, sr);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.82, 'rgba(0,0,0,0.92)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    lightCtx.fillStyle = grad;
    lightCtx.beginPath();
    lightCtx.arc(sx, sy, sr, 0, Math.PI * 2);
    lightCtx.fill();

    lightCtx.globalCompositeOperation = 'source-over';
    lightCtx.fillStyle = 'rgba(3, 6, 14, 0.94)';
    const maxR = visionR + 80;

    for (const seg of MAP.WALL_SEGMENTS) {
      const mx = (seg.x1 + seg.x2) * 0.5;
      const my = (seg.y1 + seg.y2) * 0.5;
      if (Math.abs(mx - px) > maxR + 280 || Math.abs(my - py) > maxR + 280) continue;

      const dx1 = seg.x1 - px;
      const dy1 = seg.y1 - py;
      const dx2 = seg.x2 - px;
      const dy2 = seg.y2 - py;
      const d1 = Math.hypot(dx1, dy1) || 1;
      const d2 = Math.hypot(dx2, dy2) || 1;

      const ax1 = (seg.x1 + (dx1 / d1) * 3 + offsetX) * scale;
      const ay1 = (seg.y1 + (dy1 / d1) * 3 + offsetY) * scale;
      const ax2 = (seg.x2 + (dx2 / d2) * 3 + offsetX) * scale;
      const ay2 = (seg.y2 + (dy2 / d2) * 3 + offsetY) * scale;

      const bx1 = ax1 + (dx1 / d1) * 900 * scale;
      const by1 = ay1 + (dy1 / d1) * 900 * scale;
      const bx2 = ax2 + (dx2 / d2) * 900 * scale;
      const by2 = ay2 + (dy2 / d2) * 900 * scale;

      lightCtx.beginPath();
      lightCtx.moveTo(ax1, ay1);
      lightCtx.lineTo(ax2, ay2);
      lightCtx.lineTo(bx2, by2);
      lightCtx.lineTo(bx1, by1);
      lightCtx.closePath();
      lightCtx.fill();
    }

    ctx.drawImage(lightCanvas, 0, 0, W, H);
  }

  function renderLiveCctvFeeds() {
    const lightsOut = state.crisis && state.crisis.type === 'lights';
    MAP.CAMERAS.forEach((cam, idx) => {
      const cEl = document.getElementById(`cctv-canv-${idx}`);
      if (!cEl) return;
      const cc = cEl.getContext('2d');
      const cw = cEl.width;
      const ch = cEl.height;

      cc.fillStyle = '#050a14';
      cc.fillRect(0, 0, cw, ch);

      if (lightsOut) {
        cc.fillStyle = '#f43f5e';
        cc.font = '700 13px Consolas, monospace';
        cc.textAlign = 'center';
        cc.fillText('SİNYAL YOK - ELEKTRİK KESİK', cw / 2, ch / 2);
        return;
      }

      const scale = cw / cam.viewW;
      cc.save();
      cc.scale(scale, scale);
      cc.translate(cam.viewW / 2 - cam.x, cam.viewH / 2 - cam.y);
      drawStationFloors(cc);
      for (const p of state.players) {
        if (!p.visible || p.x === null) continue;
        if (Math.abs(p.x - cam.x) <= cam.viewW / 2 + 25 && Math.abs(p.y - cam.y) <= cam.viewH / 2 + 25) {
          const rp = renderPos.get(p.id) || p;
          drawAstronaut(cc, p, rp.x, rp.y, rp.walkPhase || 0);
        }
      }
      cc.restore();

      cc.fillStyle = 'rgba(16, 185, 129, 0.06)';
      for (let y = 0; y < ch; y += 4) cc.fillRect(0, y, cw, 1);
    });
  }

  function renderMinimapCanvas(ts) {
    const mc = document.getElementById('minimap-canvas');
    if (!mc || !state) return;
    const c = mc.getContext('2d');
    const sx = mc.width / MAP.WIDTH;
    const sy = mc.height / MAP.HEIGHT;

    c.fillStyle = '#060a14';
    c.fillRect(0, 0, mc.width, mc.height);

    c.save();
    c.scale(sx, sy);

    for (const cor of MAP.CORRIDORS) {
      c.fillStyle = '#1e293b';
      c.fillRect(cor.tx * MAP.TILE, cor.ty * MAP.TILE, cor.tw * MAP.TILE, cor.th * MAP.TILE);
    }
    for (const r of MAP.ROOMS) {
      c.fillStyle = '#1e293b';
      c.fillRect(r.x, r.y, r.w, r.h);
      c.strokeStyle = r.accent;
      c.lineWidth = 5;
      c.strokeRect(r.x, r.y, r.w, r.h);

      c.fillStyle = '#e2e8f0';
      c.font = '700 44px sans-serif';
      c.textAlign = 'center';
      c.fillText(r.shortName, r.cx, r.cy + 14);
    }

    c.fillStyle = '#2dd4bf';
    c.beginPath();
    c.arc(MAP.BIO_SCANNER.x, MAP.BIO_SCANNER.y, 26, 0, Math.PI * 2);
    c.fill();

    const myTasks = new Set(state.me.tasks.filter(t => !t.completed).map(t => t.id));
    for (const t of MAP.TASKS) {
      if (!myTasks.has(t.id)) continue;
      c.fillStyle = '#facc15';
      c.beginPath();
      c.arc(t.x, t.y, 28, 0, Math.PI * 2);
      c.fill();
    }

    if (state.crisis) {
      const cp = MAP.CRISIS_PANELS[state.crisis.type];
      c.fillStyle = '#ef4444';
      c.beginPath();
      c.arc(cp.x, cp.y, 38, 0, Math.PI * 2);
      c.fill();
    }
    for (const v of state.viruses) {
      if (!v.revealed) continue;
      c.fillStyle = '#f43f5e';
      c.beginPath();
      c.arc(v.x, v.y, 36, 0, Math.PI * 2);
      c.fill();
    }

    const pulse = 30 + Math.sin(ts * 0.01) * 10;
    c.fillStyle = 'rgba(56, 189, 248, 0.35)';
    c.beginPath();
    c.arc(state.me.x, state.me.y, pulse + 16, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#38bdf8';
    c.beginPath();
    c.arc(state.me.x, state.me.y, 26, 0, Math.PI * 2);
    c.fill();

    c.restore();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  requestAnimationFrame(renderFrame);
})();
