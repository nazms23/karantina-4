const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const MAP = require('./public/shared/mapData.js');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

// ============================================================================
// HTTP + STATIC SERVER
// ============================================================================
const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (parsedUrl.pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      port: PORT,
      lanUrls: getLanUrls(PORT)
    }));
    return;
  }

  let relPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
  relPath = path.normalize(relPath).replace(/^(\.\.[\/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, relPath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
});

// ============================================================================
// PURE NODE RFC-6455 WEBSOCKET IMPLEMENTATION (ZERO EXTERNAL DEPENDENCIES)
// ============================================================================
const wsClients = new Set();

function encodeWsFrame(opcode, payloadBuffer) {
  const len = payloadBuffer.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
}

function sendJson(client, obj) {
  if (!client || client.closed || !client.socket || client.socket.destroyed) return;
  try {
    const buf = Buffer.from(JSON.stringify(obj), 'utf8');
    client.socket.write(encodeWsFrame(0x1, buf));
  } catch (_) {}
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.setNoDelay(true);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const client = {
    id: crypto.randomUUID(),
    socket,
    closed: false,
    playerId: null
  };
  wsClients.add(client);

  let buffer = Buffer.alloc(0);
  let fragments = [];

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buffer.length < 4) break;
        len = buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buffer.length < 10) break;
        len = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }

      if (len > 512 * 1024) {
        socket.destroy();
        return;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (buffer.length < offset + len) break;

      const payload = Buffer.allocUnsafe(len);
      if (masked) {
        for (let i = 0; i < len; i++) {
          payload[i] = buffer[offset + i] ^ buffer[maskOffset + (i & 3)];
        }
      } else {
        buffer.copy(payload, 0, offset, offset + len);
      }
      buffer = buffer.subarray(offset + len);

      if (opcode === 0x8) {
        client.closed = true;
        socket.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        return;
      } else if (opcode === 0x9) {
        if (!client.closed && !socket.destroyed) {
          socket.write(encodeWsFrame(0xA, payload));
        }
      } else if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          try {
            const msg = JSON.parse(full);
            handleClientMessage(client, msg);
          } catch (_) {}
        }
      }
    }
  });

  const cleanup = () => {
    if (client.closed) return;
    client.closed = true;
    wsClients.delete(client);
    handleClientDisconnect(client);
  };

  socket.on('close', cleanup);
  socket.on('end', cleanup);
  socket.on('error', cleanup);
});

setInterval(() => {
  const pingFrame = encodeWsFrame(0x9, Buffer.alloc(0));
  for (const c of wsClients) {
    if (!c.closed && c.socket && !c.socket.destroyed) {
      try { c.socket.write(pingFrame); } catch (_) {}
    }
  }
}, 15000);

// ============================================================================
// KARANTINA-4 : 4-PLAYER BALANCED GAME STATE & RULES ENGINE
// ============================================================================
const SUIT_COLORS = [
  { id: 'red', name: 'Kırmızı', hex: '#ef4444' },
  { id: 'cyan', name: 'Turkuaz', hex: '#06b6d4' },
  { id: 'lime', name: 'Yeşil', hex: '#22c55e' },
  { id: 'amber', name: 'Sarı', hex: '#eab308' },
  { id: 'violet', name: 'Mor', hex: '#a855f7' },
  { id: 'orange', name: 'Turuncu', hex: '#f97316' },
  { id: 'blue', name: 'Mavi', hex: '#3b82f6' },
  { id: 'pink', name: 'Pembe', hex: '#ec4899' }
];

const BOT_NAMES = ['Ajan Vega', 'Dr. Kaan', 'Mühendis Ela', 'Kaptan Arda'];

const PLAYER_RADIUS = 17;
const PLAYER_SPEED = 235; // px/sec
const TASKS_PER_CREW = 5;

const game = {
  phase: 'lobby', // 'lobby' | 'playing' | 'meeting' | 'vote_reveal' | 'ended'
  players: new Map(), // playerId -> player object
  hostId: null,
  chat: [],

  // Core Match Bars & Counters
  sabotageProgress: 0, // 0..100 -> 100 = Hain Wins
  wrongVotes: 0,       // 0..2   -> 2 = Hain Wins
  maxWrongVotes: 2,

  // Round Timers & Cooldowns
  roundStartedAt: 0,
  emergencyAvailableAt: 0,
  cureCooldownUntil: 0,
  scannerPulseUntil: 0,
  bioCollapseUntil: 0, // Non-zero when all crewmates are active-infected!

  // Active Sabotages
  activeViruses: [], // { id, nodeId, roomId, roomName, x, y, plantedAt }
  crisis: null,      // null | { type: 'lights' | 'reactor', startedAt }

  // Detective & Forensic Systems
  clues: [],         // { id, type: 'vent' | 'virus', x, y, label, createdAt, expiresAt }
  footprints: [],    // { id, x, y, angle, createdAt, expiresAt }
  sensorLogs: [],    // { id, sensorId, sensorName, time, bioFlagAt }
  sensorFlashes: {}, // sensorId -> flashUntil timestamp

  // Meeting State
  meeting: null,     // { callerName, reason, endsAt, suddenDeathBio, votes: {}, result: null }
  winner: null       // { team: 'crew' | 'impostor', reason: string, impostorName: string }
};

function pickAvailableColor(preferredId) {
  const used = new Set([...game.players.values()].map(p => p.colorId));
  if (preferredId && !used.has(preferredId) && SUIT_COLORS.some(c => c.id === preferredId)) {
    return SUIT_COLORS.find(c => c.id === preferredId);
  }
  return SUIT_COLORS.find(c => !used.has(c.id)) || SUIT_COLORS[0];
}

function reassignHostIfNeeded() {
  const currentHost = game.players.get(game.hostId);
  if (currentHost && !currentHost.isBot && currentHost.connected) return;
  for (const p of game.players.values()) {
    if (!p.isBot && p.connected) {
      game.hostId = p.id;
      return;
    }
  }
  game.hostId = null;
}

function addSystemChat(text, tone = 'info') {
  game.chat.push({
    id: crypto.randomUUID(),
    system: true,
    tone,
    text,
    time: Date.now()
  });
  if (game.chat.length > 60) game.chat.shift();
}

function sendToast(player, text, tone = 'info') {
  if (!player || player.isBot || !player.client) return;
  sendJson(player.client, { type: 'toast', text, tone });
}

function createPlayer({ id, name, colorId, isBot = false, client = null }) {
  const col = pickAvailableColor(colorId);
  const idx = game.players.size % MAP.SPAWN_POINTS.length;
  const sp = MAP.SPAWN_POINTS[idx];
  return {
    id,
    name: (name || 'Astronot').slice(0, 16),
    colorId: col.id,
    colorHex: col.hex,
    colorName: col.name,
    isBot,
    connected: true,
    disconnectedAt: 0,
    client,

    // Spatial
    x: sp.x,
    y: sp.y,
    vx: 0,
    vy: 0,
    inputX: 0,
    inputY: 0,
    facing: 1,

    // Match Role & Status
    role: 'crew', // 'crew' | 'impostor'
    infectionState: 'clean', // 'clean' | 'incubating' | 'infected'
    incubateUntil: 0,
    quarantineUntil: 0,
    inVentId: null,
    watchingCctv: false,

    // Tasks
    tasks: [], // [{ id, completed }]

    // Cooldowns & Forensics
    hasEmergencyBtn: true,
    scanCooldownUntil: 0,
    infectCooldownUntil: 0,
    virusCooldownUntil: 0,
    crisisCooldownUntil: 0,
    ventCooldownUntil: 0,
    muddyUntil: 0,
    lastFootprintAt: 0,
    sensorTouchMap: {},

    // Bot AI state
    botTarget: null,
    botWaitUntil: 0,
    botVoteAt: 0
  };
}

// ============================================================================
// CLIENT MESSAGE HANDLERS
// ============================================================================
function handleClientMessage(client, msg) {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'join') {
    const sessionId = typeof msg.sessionId === 'string' && msg.sessionId.length >= 8
      ? msg.sessionId.slice(0, 48)
      : crypto.randomUUID();
    const cleanName = String(msg.name || '').trim().slice(0, 16) || `Oyuncu ${game.players.size + 1}`;

    // Reconnect support if player already exists
    if (game.players.has(sessionId)) {
      const existing = game.players.get(sessionId);
      existing.client = client;
      existing.connected = true;
      existing.disconnectedAt = 0;
      if (game.phase === 'lobby' && msg.name) {
        existing.name = cleanName;
      }
      client.playerId = existing.id;
      reassignHostIfNeeded();
      sendJson(client, { type: 'joined', playerId: existing.id, sessionId: existing.id });
      broadcastLobbyOrState();
      return;
    }

    if (game.phase !== 'lobby') {
      sendJson(client, {
        type: 'join_error',
        message: 'Şu an aktif bir tur oynanıyor! Tur bitince lobiye katılabilirsin.'
      });
      return;
    }

    if (game.players.size >= 6) {
      sendJson(client, {
        type: 'join_error',
        message: 'Oda dolu (Maksimum 6 oyuncu).'
      });
      return;
    }

    const player = createPlayer({
      id: sessionId,
      name: cleanName,
      colorId: msg.colorId,
      isBot: false,
      client
    });
    game.players.set(player.id, player);
    client.playerId = player.id;
    reassignHostIfNeeded();

    addSystemChat(`${player.name} istasyona bağlandı.`, 'info');
    sendJson(client, { type: 'joined', playerId: player.id, sessionId: player.id });
    broadcastLobbyOrState();
    return;
  }

  const player = client.playerId ? game.players.get(client.playerId) : null;
  if (!player) return;

  switch (msg.type) {
    case 'select_color': {
      if (game.phase !== 'lobby') return;
      const usedByOther = [...game.players.values()].some(
        p => p.id !== player.id && p.colorId === msg.colorId
      );
      const col = SUIT_COLORS.find(c => c.id === msg.colorId);
      if (col && !usedByOther) {
        player.colorId = col.id;
        player.colorHex = col.hex;
        player.colorName = col.name;
        broadcastLobbyOrState();
      }
      break;
    }

    case 'update_name': {
      if (game.phase !== 'lobby') return;
      const newName = String(msg.name || '').trim().slice(0, 16);
      if (newName) {
        player.name = newName;
        broadcastLobbyOrState();
      }
      break;
    }

    case 'add_bot': {
      if (game.phase !== 'lobby' || player.id !== game.hostId) return;
      if (game.players.size >= 6) return;
      const botIndex = [...game.players.values()].filter(p => p.isBot).length;
      const botId = 'bot_' + crypto.randomUUID().slice(0, 8);
      const bot = createPlayer({
        id: botId,
        name: BOT_NAMES[botIndex % BOT_NAMES.length] + ' (Bot)',
        isBot: true
      });
      game.players.set(bot.id, bot);
      addSystemChat(`${bot.name} test ekibine katıldı.`, 'info');
      broadcastLobbyOrState();
      break;
    }

    case 'remove_bot': {
      if (game.phase !== 'lobby' || player.id !== game.hostId) return;
      const bots = [...game.players.values()].filter(p => p.isBot);
      if (bots.length > 0) {
        const lastBot = bots[bots.length - 1];
        game.players.delete(lastBot.id);
        broadcastLobbyOrState();
      }
      break;
    }

    case 'start_game': {
      if (game.phase !== 'lobby' || player.id !== game.hostId) return;
      if (game.players.size < 3) {
        sendToast(player, 'Oyunu başlatmak için en az 3 (ideal 4) oyuncu gerekli! İstersen Bot ekleyebilirsin.', 'warn');
        return;
      }
      startNewMatch();
      break;
    }

    case 'return_lobby': {
      if (game.phase !== 'ended' || player.id !== game.hostId) return;
      resetToLobby();
      break;
    }

    case 'input': {
      if (game.phase !== 'playing') {
        player.inputX = 0;
        player.inputY = 0;
        return;
      }
      let dx = Number(msg.dx) || 0;
      let dy = Number(msg.dy) || 0;
      const mag = Math.hypot(dx, dy);
      if (mag > 1) {
        dx /= mag;
        dy /= mag;
      }
      player.inputX = mag < 0.08 ? 0 : dx;
      player.inputY = mag < 0.08 ? 0 : dy;
      if (Math.abs(player.inputX) > 0.1) {
        player.facing = player.inputX > 0 ? 1 : -1;
      }
      if ( (Math.abs(player.inputX) > 0.2 || Math.abs(player.inputY) > 0.2) && player.watchingCctv) {
        player.watchingCctv = false;
      }
      break;
    }

    case 'chat': {
      if (game.phase !== 'lobby' && game.phase !== 'meeting' && game.phase !== 'ended') return;
      const text = String(msg.text || '').trim().slice(0, 140);
      if (!text) return;
      game.chat.push({
        id: crypto.randomUUID(),
        system: false,
        senderId: player.id,
        senderName: player.name,
        senderColor: player.colorHex,
        text,
        time: Date.now()
      });
      if (game.chat.length > 60) game.chat.shift();
      broadcastLobbyOrState();
      break;
    }

    case 'complete_task': {
      if (game.phase !== 'playing') return;
      if (isQuarantined(player) || player.inVentId) return;
      const tEntry = player.tasks.find(t => t.id === msg.taskId);
      const tMeta = MAP.TASKS.find(t => t.id === msg.taskId);
      if (!tEntry || !tMeta || tEntry.completed) return;
      if (Math.hypot(player.x - tMeta.x, player.y - tMeta.y) > 110) return;

      tEntry.completed = true;
      if (player.role === 'crew') {
        sendToast(player, `Görev Tamamlandı: ${tMeta.title}`, 'success');
        checkWinConditions();
      } else {
        sendToast(player, `Sahte Görev Simüle Edildi: ${tMeta.title}`, 'info');
      }
      break;
    }

    case 'scan_bio': {
      if (game.phase !== 'playing') return;
      if (isQuarantined(player) || player.inVentId) return;
      if (Math.hypot(player.x - MAP.BIO_SCANNER.x, player.y - MAP.BIO_SCANNER.y) > 105) return;
      const now = Date.now();
      if (now < player.scanCooldownUntil) {
        const rem = Math.ceil((player.scanCooldownUntil - now) / 1000);
        sendToast(player, `Kişisel tarama için ${rem} sn beklemelisin.`, 'warn');
        return;
      }

      player.scanCooldownUntil = now + 16000;
      game.scannerPulseUntil = now + 3500;

      if (player.role === 'impostor') {
        sendToast(player, 'TARAMA SİMÜLASYONU: Dışarıdan normal tarama ışığı yansıtıldı.', 'info');
        return;
      }

      if (player.infectionState === 'clean') {
        sendToast(player, 'TARAMA SONUCU: TEMİZ! Kanında herhangi bir patojen yok.', 'success');
      } else {
        if (now >= game.cureCooldownUntil) {
          player.infectionState = 'clean';
          player.incubateUntil = 0;
          game.cureCooldownUntil = now + 38000;
          if (game.bioCollapseUntil > 0) {
            game.bioCollapseUntil = 0;
            addSystemChat('ACİL ANONS: Revirde arındırma yapıldı, tam salgın çöküşü durduruldu!', 'success');
          }
          sendToast(player, 'ENFEKSİYON TESPİT EDİLDİ VE ARINDIRILDI! (Ünite 38 sn şarjda)', 'success');
        } else {
          const rem = Math.ceil((game.cureCooldownUntil - now) / 1000);
          sendToast(player, `TEHLİKE: ENFEKTESİN! Arındırma ünitesi şarj oluyor (${rem} sn kaldı)!`, 'danger');
        }
      }
      break;
    }

    case 'toggle_cctv': {
      if (game.phase !== 'playing') return;
      if (msg.open) {
        if (isQuarantined(player) || player.inVentId) return;
        if (Math.hypot(player.x - MAP.CCTV_TERMINAL.x, player.y - MAP.CCTV_TERMINAL.y) <= 105) {
          player.watchingCctv = true;
        }
      } else {
        player.watchingCctv = false;
      }
      break;
    }

    case 'call_meeting': {
      if (game.phase !== 'playing') return;
      if (isQuarantined(player) || player.inVentId) return;
      if (Math.hypot(player.x - MAP.EMERGENCY_BUTTON.x, player.y - MAP.EMERGENCY_BUTTON.y) > 110) return;

      const now = Date.now();
      if (game.crisis && game.crisis.type === 'reactor' && game.bioCollapseUntil === 0) {
        sendToast(player, 'Reaktör krizi aktifken Acil Toplantı çağrılamaz! Önce Reaktörü tamir edin!', 'danger');
        return;
      }
      if (!player.hasEmergencyBtn && game.bioCollapseUntil === 0) {
        sendToast(player, 'Bu turdaki kişisel Acil Toplantı hakkını zaten kullandın!', 'warn');
        return;
      }
      if (now < game.emergencyAvailableAt && game.bioCollapseUntil === 0) {
        const rem = Math.ceil((game.emergencyAvailableAt - now) / 1000);
        sendToast(player, `Acil Toplantı butonu ${rem} sn sonra aktif olacak.`, 'warn');
        return;
      }

      if (game.bioCollapseUntil === 0) {
        player.hasEmergencyBtn = false;
      }
      triggerMeeting(player.name, game.bioCollapseUntil > 0);
      break;
    }

    case 'cast_vote': {
      if (game.phase !== 'meeting' || !game.meeting) return;
      const targetId = msg.targetId; // playerId or 'skip'
      if (targetId !== 'skip' && !game.players.has(targetId)) return;
      if (game.meeting.votes[player.id]) return;

      game.meeting.votes[player.id] = targetId;
      addSystemChat(`${player.name} oyunu kullandı.`, 'info');
      checkAllVotesCast();
      break;
    }

    // ==================== HAIN (IMPOSTOR) ACTIONS ====================
    case 'infect_target': {
      if (game.phase !== 'playing' || player.role !== 'impostor') return;
      if (isQuarantined(player) || player.inVentId) return;
      const now = Date.now();
      if (now < player.infectCooldownUntil) return;

      let bestTarget = null;
      let bestDist = 122;
      for (const other of game.players.values()) {
        if (other.id === player.id || other.role !== 'crew') continue;
        if (isQuarantined(other) || other.infectionState !== 'clean') continue;
        const d = Math.hypot(other.x - player.x, other.y - player.y);
        if (d <= bestDist && MAP.hasLineOfSight(player.x, player.y, other.x, other.y)) {
          bestDist = d;
          bestTarget = other;
        }
      }

      if (!bestTarget) {
        sendToast(player, 'Menzilde enfekte edilebilir temiz bir mürettebat yok.', 'warn');
        return;
      }

      bestTarget.infectionState = 'incubating';
      bestTarget.incubateUntil = now + 12000; // 12s silent incubation
      player.infectCooldownUntil = now + 26000;
      sendToast(player, `${bestTarget.name} gizlice enfekte edildi! (12 sn kuluçka başladı)`, 'danger');
      break;
    }

    case 'plant_virus': {
      if (game.phase !== 'playing' || player.role !== 'impostor') return;
      if (isQuarantined(player) || player.inVentId) return;
      const now = Date.now();
      if (now < player.virusCooldownUntil) return;
      if (game.activeViruses.length >= 2) {
        sendToast(player, 'Aynı anda en fazla 2 aktif gizli virüs bulunabilir!', 'warn');
        return;
      }

      const node = MAP.VIRUS_NODES.find(
        n => Math.hypot(n.x - player.x, n.y - player.y) <= 100 &&
             !game.activeViruses.some(v => v.nodeId === n.id)
      );
      if (!node) return;

      game.activeViruses.push({
        id: crypto.randomUUID(),
        nodeId: node.id,
        roomId: node.roomId,
        roomName: node.roomName,
        x: node.x,
        y: node.y,
        plantedAt: now
      });
      game.clues.push({
        id: crypto.randomUUID(),
        type: 'virus',
        x: node.x,
        y: node.y,
        label: 'Terminalde taze elektromanyetik kurcalama izi!',
        createdAt: now,
        expiresAt: now + 15000
      });
      player.virusCooldownUntil = now + 21000;
      sendToast(player, `${node.roomName} terminaline gizli sabotaj virüsü kuruldu!`, 'danger');
      break;
    }

    case 'defuse_virus': {
      if (game.phase !== 'playing') return;
      if (isQuarantined(player) || player.inVentId) return;
      const idx = game.activeViruses.findIndex(
        v => Math.hypot(v.x - player.x, v.y - player.y) <= 105
      );
      if (idx === -1) return;
      const removed = game.activeViruses.splice(idx, 1)[0];
      const floor = game.wrongVotes * 25;
      game.sabotageProgress = Math.max(floor, game.sabotageProgress - 3);
      sendToast(player, `${removed.roomName} virüsü imha edildi! (-%3 Sabotaj)`, 'success');
      break;
    }

    case 'trigger_crisis': {
      if (game.phase !== 'playing' || player.role !== 'impostor') return;
      if (isQuarantined(player)) return;
      const now = Date.now();
      if (game.crisis || now < player.crisisCooldownUntil) return;
      const cType = msg.crisisType === 'reactor' ? 'reactor' : 'lights';
      game.crisis = { type: cType, startedAt: now };
      player.crisisCooldownUntil = now + 35000;

      if (cType === 'lights') {
        for (const p of game.players.values()) p.watchingCctv = false;
      }
      sendToast(
        player,
        cType === 'lights' ? 'Elektrik kesintisi başlatıldı! Görüş alanı ve kameralar kapandı.' : 'Reaktör aşırı yüklemesi başlatıldı!',
        'danger'
      );
      break;
    }

    case 'fix_crisis': {
      if (game.phase !== 'playing' || !game.crisis) return;
      if (isQuarantined(player) || player.inVentId) return;
      const panel = MAP.CRISIS_PANELS[game.crisis.type];
      if (!panel || Math.hypot(player.x - panel.x, player.y - panel.y) > 105) return;

      const fixedType = game.crisis.type;
      game.crisis = null;
      for (const p of game.players.values()) {
        if (p.role === 'impostor') {
          p.crisisCooldownUntil = Math.max(p.crisisCooldownUntil, Date.now() + 28000);
        }
      }
      sendToast(
        player,
        fixedType === 'lights' ? 'Şalterler onarıldı, istasyon ışıkları geri geldi!' : 'Reaktör soğutuldu, kriz durduruldu!',
        'success'
      );
      break;
    }

    case 'vent_action': {
      if (game.phase !== 'playing' || player.role !== 'impostor') return;
      if (isQuarantined(player)) return;
      const now = Date.now();

      if (msg.action === 'enter') {
        if (player.inVentId || now < player.ventCooldownUntil) return;
        const nearVent = MAP.VENTS.find(v => Math.hypot(v.x - player.x, v.y - player.y) <= 85);
        if (!nearVent) return;
        player.inVentId = nearVent.id;
        player.x = nearVent.x;
        player.y = nearVent.y;
        player.inputX = 0;
        player.inputY = 0;
        leaveVentClue(nearVent, now);
      } else if (msg.action === 'hop') {
        if (!player.inVentId) return;
        const curVent = MAP.VENTS.find(v => v.id === player.inVentId);
        if (!curVent || !curVent.targets.includes(msg.targetVentId)) return;
        const nextVent = MAP.VENTS.find(v => v.id === msg.targetVentId);
        if (!nextVent) return;
        player.inVentId = nextVent.id;
        player.x = nextVent.x;
        player.y = nextVent.y;
      } else if (msg.action === 'exit') {
        if (!player.inVentId) return;
        const curVent = MAP.VENTS.find(v => v.id === player.inVentId);
        player.inVentId = null;
        player.ventCooldownUntil = now + 9000;
        if (curVent) leaveVentClue(curVent, now);
      }
      break;
    }
  }
}

function leaveVentClue(vent, now) {
  game.clues.push({
    id: crypto.randomUUID(),
    type: 'vent',
    x: vent.x,
    y: vent.y,
    label: `${vent.roomName} havalandırma kapağı sıcak ve titreşiyor!`,
    createdAt: now,
    expiresAt: now + 14000
  });
}

function handleClientDisconnect(client) {
  if (!client.playerId) return;
  const player = game.players.get(client.playerId);
  if (!player) return;

  player.connected = false;
  player.disconnectedAt = Date.now();
  player.client = null;
  player.inputX = 0;
  player.inputY = 0;
  player.watchingCctv = false;

  if (game.phase === 'lobby') {
    game.players.delete(player.id);
    addSystemChat(`${player.name} lobiden ayrıldı.`, 'warn');
  } else if (game.phase === 'meeting') {
    checkAllVotesCast();
  }

  reassignHostIfNeeded();

  // If zero connected human players remain during an active match, reset cleanly after check
  const anyHumanConnected = [...game.players.values()].some(p => !p.isBot && p.connected);
  if (!anyHumanConnected && game.phase !== 'lobby') {
    game.players.clear();
    resetToLobby();
    return;
  }

  broadcastLobbyOrState();
}

// ============================================================================
// MATCH LIFECYCLE & RULES
// ============================================================================
function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function startNewMatch() {
  const now = Date.now();
  game.phase = 'playing';
  game.sabotageProgress = 0;
  game.wrongVotes = 0;
  game.roundStartedAt = now;
  game.emergencyAvailableAt = now + 20000;
  game.cureCooldownUntil = 0;
  game.scannerPulseUntil = 0;
  game.bioCollapseUntil = 0;
  game.activeViruses = [];
  game.crisis = null;
  game.clues = [];
  game.footprints = [];
  game.sensorLogs = [];
  game.sensorFlashes = {};
  game.meeting = null;
  game.winner = null;
  game.chat = [];

  const plist = shuffle([...game.players.values()]);
  const impostorIndex = Math.floor(Math.random() * plist.length);

  plist.forEach((p, idx) => {
    const sp = MAP.SPAWN_POINTS[idx % MAP.SPAWN_POINTS.length];
    p.x = sp.x;
    p.y = sp.y;
    p.inputX = 0;
    p.inputY = 0;
    p.role = idx === impostorIndex ? 'impostor' : 'crew';
    p.infectionState = 'clean';
    p.incubateUntil = 0;
    p.quarantineUntil = 0;
    p.inVentId = null;
    p.watchingCctv = false;
    p.hasEmergencyBtn = true;
    p.scanCooldownUntil = 0;
    p.infectCooldownUntil = now + 12000;
    p.virusCooldownUntil = now + 10000;
    p.crisisCooldownUntil = now + 16000;
    p.ventCooldownUntil = 0;
    p.muddyUntil = 0;
    p.botTarget = null;
    p.botWaitUntil = now + 1500;

    const pickedTasks = shuffle(MAP.TASKS).slice(0, TASKS_PER_CREW);
    p.tasks = pickedTasks.map(t => ({ id: t.id, completed: false }));
  });

  addSystemChat('İstasyon KARANTİNA-4 protokolü başlatıldı! İçinizden 1 kişi HAİN.', 'warn');
  broadcastLobbyOrState();

  for (const p of game.players.values()) {
    if (!p.isBot && p.client) {
      sendJson(p.client, {
        type: 'role_reveal',
        role: p.role,
        playerCount: game.players.size
      });
    }
  }
}

function resetToLobby() {
  game.phase = 'lobby';
  game.sabotageProgress = 0;
  game.wrongVotes = 0;
  game.activeViruses = [];
  game.crisis = null;
  game.clues = [];
  game.footprints = [];
  game.sensorLogs = [];
  game.meeting = null;
  game.winner = null;
  game.bioCollapseUntil = 0;

  // Remove disconnected players when returning to lobby
  for (const [id, p] of game.players.entries()) {
    if (!p.isBot && !p.connected) {
      game.players.delete(id);
    } else {
      p.inVentId = null;
      p.quarantineUntil = 0;
      p.infectionState = 'clean';
      p.watchingCctv = false;
    }
  }
  reassignHostIfNeeded();
  addSystemChat('Lobiye dönüldü. Yeni tur için hazır!', 'info');
  broadcastLobbyOrState();
}

function isQuarantined(p, now = Date.now()) {
  return p.quarantineUntil > now;
}

function getTaskStats() {
  let total = 0;
  let done = 0;
  for (const p of game.players.values()) {
    if (p.role === 'crew') {
      for (const t of p.tasks) {
        total++;
        if (t.completed) done++;
      }
    }
  }
  return { total, done, percent: total > 0 ? Math.round((done / total) * 100) : 0 };
}

function triggerMeeting(callerName, suddenDeathBio = false) {
  const now = Date.now();
  game.phase = 'meeting';
  game.crisis = null; // Clear active reactor/lights crisis on meeting
  game.meeting = {
    callerName,
    reason: suddenDeathBio
      ? 'SON ŞANS TOPLANTISI! Tüm mürettebat enfekte oldu — Hain şimdi bulunamazsa Hain kazanır!'
      : `${callerName} Acil Toplantı butonuna bastı!`,
    endsAt: now + 75000,
    suddenDeathBio,
    votes: {},
    result: null
  };

  for (const p of game.players.values()) {
    p.inputX = 0;
    p.inputY = 0;
    p.inVentId = null;
    p.watchingCctv = false;
    if (p.isBot) {
      p.botVoteAt = now + 4500 + Math.random() * 6500;
    }
  }

  addSystemChat(`ACİL TOPLANTI: ${game.meeting.reason}`, 'danger');
  broadcastLobbyOrState();
}

function checkAllVotesCast() {
  if (game.phase !== 'meeting' || !game.meeting) return;
  const activeVoters = [...game.players.values()].filter(p => p.isBot || p.connected);
  const allVoted = activeVoters.every(p => Boolean(game.meeting.votes[p.id]));
  if (allVoted) {
    finalizeMeetingVotes();
  }
}

function finalizeMeetingVotes() {
  if (game.phase !== 'meeting' || !game.meeting) return;
  const now = Date.now();
  const counts = { skip: 0 };
  for (const p of game.players.values()) counts[p.id] = 0;

  for (const targetId of Object.values(game.meeting.votes)) {
    if (counts[targetId] !== undefined) counts[targetId]++;
  }

  let topChoice = 'skip';
  let topCount = -1;
  let tie = false;

  for (const [choice, cnt] of Object.entries(counts)) {
    if (cnt > topCount) {
      topCount = cnt;
      topChoice = choice;
      tie = false;
    } else if (cnt === topCount) {
      tie = true;
    }
  }

  let outcomeType = 'skip';
  let targetPlayer = null;
  let headline = 'KARAR: PAS GEÇİLDİ';
  let subtext = tie ? 'Oylar eşit çıktı. Kimse karantinaya alınmadı.' : 'Çoğunluk pas geçti. Kimse karantinaya alınmadı.';

  if (!tie && topChoice !== 'skip') {
    targetPlayer = game.players.get(topChoice) || null;
    if (targetPlayer) {
      if (targetPlayer.role === 'impostor') {
        outcomeType = 'caught_impostor';
        headline = `${targetPlayer.name} HAİNDİ!`;
        subtext = 'Mürettebat doğru kişiyi tespit etti ve istasyonu kurtardı!';
      } else {
        outcomeType = 'wrong_crew';
        game.wrongVotes++;
        game.sabotageProgress = Math.min(100, game.sabotageProgress + 25);
        headline = `YANLIŞ KARAR! ${targetPlayer.name} MASUMDU!`;
        subtext = `Ceza: 45 sn Karantina + %25 Sabotaj İlerlemesi! (Yanlış Oylama: ${game.wrongVotes}/${game.maxWrongVotes})`;
      }
    }
  }

  game.phase = 'vote_reveal';
  game.meeting.result = {
    outcomeType,
    targetId: targetPlayer ? targetPlayer.id : null,
    targetName: targetPlayer ? targetPlayer.name : null,
    headline,
    subtext,
    counts,
    resumeAt: now + 5500
  };
  addSystemChat(`${headline} — ${subtext}`, outcomeType === 'caught_impostor' ? 'success' : 'warn');
  broadcastLobbyOrState();
}

function resumeAfterVoteReveal() {
  if (game.phase !== 'vote_reveal' || !game.meeting || !game.meeting.result) return;
  const now = Date.now();
  const res = game.meeting.result;
  const wasSuddenDeath = game.meeting.suddenDeathBio;

  if (res.outcomeType === 'caught_impostor') {
    endMatch('crew', `Hain (${res.targetName}) oylamada deşifre edildi!`);
    return;
  }

  if (wasSuddenDeath) {
    endMatch('impostor', 'Son Şans Toplantısında Hain bulunamadı ve tam enfeksiyon istasyonu ele geçirdi!');
    return;
  }

  if (game.wrongVotes >= game.maxWrongVotes) {
    endMatch('impostor', 'Mürettebat 2 kez masum birini karantinaya aldı ve istasyon kontrolü çöktü!');
    return;
  }

  if (game.sabotageProgress >= 100) {
    endMatch('impostor', 'Yanlış oylama cezasıyla Sabotaj %100 seviyesine ulaştı!');
    return;
  }

  // Reposition players around Merkez; put wrongly voted crewmate into Quarantine Pod for 45s
  let spIdx = 0;
  for (const p of game.players.values()) {
    p.inVentId = null;
    p.watchingCctv = false;
    p.inputX = 0;
    p.inputY = 0;

    if (res.outcomeType === 'wrong_crew' && p.id === res.targetId) {
      p.quarantineUntil = now + 45000;
      p.x = MAP.QUARANTINE_POD.cx;
      p.y = MAP.QUARANTINE_POD.cy;
    } else if (isQuarantined(p, now)) {
      p.x = MAP.QUARANTINE_POD.cx;
      p.y = MAP.QUARANTINE_POD.cy;
    } else {
      const sp = MAP.SPAWN_POINTS[spIdx % MAP.SPAWN_POINTS.length];
      spIdx++;
      p.x = sp.x;
      p.y = sp.y;
    }

    if (p.role === 'impostor') {
      p.infectCooldownUntil = Math.max(p.infectCooldownUntil, now + 12000);
      p.virusCooldownUntil = Math.max(p.virusCooldownUntil, now + 10000);
      p.crisisCooldownUntil = Math.max(p.crisisCooldownUntil, now + 15000);
    }
  }

  game.emergencyAvailableAt = now + 22000;
  game.meeting = null;
  game.phase = 'playing';
  broadcastLobbyOrState();
}

function endMatch(winningTeam, reason) {
  const imp = [...game.players.values()].find(p => p.role === 'impostor');
  game.phase = 'ended';
  game.winner = {
    team: winningTeam,
    reason,
    impostorId: imp ? imp.id : null,
    impostorName: imp ? imp.name : 'Bilinmiyor'
  };
  addSystemChat(
    winningTeam === 'crew'
      ? `OYUN BİTTİ — MASUMLAR KAZANDI! (${reason})`
      : `OYUN BİTTİ — HAİN (${game.winner.impostorName}) KAZANDI! (${reason})`,
    winningTeam === 'crew' ? 'success' : 'danger'
  );
  broadcastLobbyOrState();
}

function checkWinConditions() {
  if (game.phase !== 'playing') return;

  const taskStats = getTaskStats();
  if (taskStats.total > 0 && taskStats.done >= taskStats.total) {
    endMatch('crew', 'Mürettebat tüm istasyon görevlerini (%100) başarıyla tamamladı!');
    return;
  }

  if (game.sabotageProgress >= 100) {
    endMatch('impostor', 'Sabotaj sayacı %100 oldu ve istasyon sistemleri çöktü!');
    return;
  }
}

// ============================================================================
// SIMPLE SMART BOT AI (FOR SOLO TESTING OR FILLING 4TH SLOT)
// ============================================================================
function updateBotAI(bot, now) {
  if (game.phase === 'meeting' && game.meeting) {
    if (!game.meeting.votes[bot.id] && now >= bot.botVoteAt) {
      // Bots vote cautiously (mostly skip unless crisis/late game, never omnisciently cheating)
      const candidates = [...game.players.values()].filter(p => p.id !== bot.id && !isQuarantined(p, now));
      if (Math.random() < 0.62 || candidates.length === 0) {
        game.meeting.votes[bot.id] = 'skip';
      } else {
        const pick = candidates[Math.floor(Math.random() * candidates.length)];
        game.meeting.votes[bot.id] = pick.id;
      }
      addSystemChat(`${bot.name} oyunu kullandı.`, 'info');
      checkAllVotesCast();
    }
    return;
  }

  if (game.phase !== 'playing' || isQuarantined(bot, now)) {
    bot.inputX = 0;
    bot.inputY = 0;
    return;
  }

  if (now < bot.botWaitUntil) {
    bot.inputX = 0;
    bot.inputY = 0;
    return;
  }

  // Decide destination
  if (!bot.botTarget) {
    if (game.crisis) {
      const panel = MAP.CRISIS_PANELS[game.crisis.type];
      bot.botTarget = { x: panel.x, y: panel.y, kind: 'fix_crisis' };
    } else if (bot.role === 'crew') {
      const visibleVirus = game.activeViruses.find(v => now - v.plantedAt > 14000);
      const pendingTask = bot.tasks.find(t => !t.completed);
      if (visibleVirus && Math.random() < 0.5) {
        bot.botTarget = { x: visibleVirus.x, y: visibleVirus.y, kind: 'defuse' };
      } else if (bot.infectionState === 'infected' && now >= game.cureCooldownUntil && Math.random() < 0.35) {
        bot.botTarget = { x: MAP.BIO_SCANNER.x, y: MAP.BIO_SCANNER.y, kind: 'scan' };
      } else if (pendingTask) {
        const meta = MAP.TASKS.find(t => t.id === pendingTask.id);
        bot.botTarget = { x: meta.x, y: meta.y, kind: 'task', taskId: pendingTask.id };
      }
    } else {
      // Impostor bot
      if (game.activeViruses.length < 2 && now >= bot.virusCooldownUntil && Math.random() < 0.5) {
        const avail = MAP.VIRUS_NODES.filter(n => !game.activeViruses.some(v => v.nodeId === n.id));
        if (avail.length > 0) {
          const n = avail[Math.floor(Math.random() * avail.length)];
          bot.botTarget = { x: n.x, y: n.y, kind: 'virus' };
        }
      }
      if (!bot.botTarget) {
        const r = MAP.ROOMS[Math.floor(Math.random() * MAP.ROOMS.length)];
        bot.botTarget = { x: r.cx, y: r.cy, kind: 'roam' };
      }
    }

    if (!bot.botTarget) {
      const r = MAP.ROOMS[Math.floor(Math.random() * MAP.ROOMS.length)];
      bot.botTarget = { x: r.cx, y: r.cy, kind: 'roam' };
    }
  }

  // Opportunistic impostor bot infection
  if (bot.role === 'impostor' && now >= bot.infectCooldownUntil) {
    for (const other of game.players.values()) {
      if (other.role === 'crew' && other.infectionState === 'clean' && !isQuarantined(other, now)) {
        if (Math.hypot(other.x - bot.x, other.y - bot.y) < 105 && MAP.hasLineOfSight(bot.x, bot.y, other.x, other.y)) {
          other.infectionState = 'incubating';
          other.incubateUntil = now + 12000;
          bot.infectCooldownUntil = now + 26000;
          break;
        }
      }
    }
  }

  const dx = bot.botTarget.x - bot.x;
  const dy = bot.botTarget.y - bot.y;
  const dist = Math.hypot(dx, dy);

  if (dist < 45) {
    bot.inputX = 0;
    bot.inputY = 0;
    const kind = bot.botTarget.kind;
    const taskId = bot.botTarget.taskId;
    bot.botTarget = null;
    bot.botWaitUntil = now + 2400;

    if (kind === 'task' && taskId) {
      const t = bot.tasks.find(x => x.id === taskId);
      if (t) {
        t.completed = true;
        checkWinConditions();
      }
    } else if (kind === 'fix_crisis' && game.crisis) {
      game.crisis = null;
    } else if (kind === 'defuse') {
      const idx = game.activeViruses.findIndex(v => Math.hypot(v.x - bot.x, v.y - bot.y) <= 105);
      if (idx !== -1) game.activeViruses.splice(idx, 1);
    } else if (kind === 'scan' && now >= game.cureCooldownUntil) {
      bot.infectionState = 'clean';
      game.cureCooldownUntil = now + 38000;
      game.scannerPulseUntil = now + 3500;
      if (game.bioCollapseUntil > 0) game.bioCollapseUntil = 0;
    } else if (kind === 'virus' && bot.role === 'impostor' && now >= bot.virusCooldownUntil && game.activeViruses.length < 2) {
      const node = MAP.VIRUS_NODES.find(n => Math.hypot(n.x - bot.x, n.y - bot.y) <= 100 && !game.activeViruses.some(v => v.nodeId === n.id));
      if (node) {
        game.activeViruses.push({
          id: crypto.randomUUID(),
          nodeId: node.id,
          roomId: node.roomId,
          roomName: node.roomName,
          x: node.x,
          y: node.y,
          plantedAt: now
        });
        bot.virusCooldownUntil = now + 21000;
      }
    }
  } else {
    // Simple wall-unstuck steering if direct path hits a wall
    let ux = dx / dist;
    let uy = dy / dist;
    const probeX = bot.x + ux * 36;
    const probeY = bot.y + uy * 36;
    if (!MAP.isWalkableTile(Math.floor(probeX / MAP.TILE), Math.floor(probeY / MAP.TILE))) {
      // Head toward Ana Orta Koridor center first to navigate cleanly between rooms
      const hubY = 19.5 * MAP.TILE;
      const hubX = Math.max(9 * MAP.TILE, Math.min(46 * MAP.TILE, bot.x));
      const hdx = hubX - bot.x;
      const hdy = hubY - bot.y;
      const hd = Math.hypot(hdx, hdy) || 1;
      if (hd > 60) {
        ux = hdx / hd;
        uy = hdy / hd;
      } else {
        const temp = ux;
        ux = -uy;
        uy = temp;
      }
    }
    bot.inputX = ux;
    bot.inputY = uy;
    if (Math.abs(ux) > 0.1) bot.facing = ux > 0 ? 1 : -1;
  }
}

// ============================================================================
// AUTHORITATIVE 20Hz SIMULATION LOOP
// ============================================================================
let lastTick = Date.now();

setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;

  if (game.phase === 'meeting' && game.meeting) {
    for (const p of game.players.values()) {
      if (p.isBot) updateBotAI(p, now);
    }
    if (now >= game.meeting.endsAt) {
      finalizeMeetingVotes();
    }
    broadcastLobbyOrState();
    return;
  }

  if (game.phase === 'vote_reveal' && game.meeting && game.meeting.result) {
    if (now >= game.meeting.result.resumeAt) {
      resumeAfterVoteReveal();
    }
    return;
  }

  if (game.phase !== 'playing') return;

  // 1. Update Players, Quarantine Releases, Incubations, Sensors & Footprints
  let totalCrew = 0;
  let activeInfectedCrew = 0;

  for (const p of game.players.values()) {
    if (p.isBot) updateBotAI(p, now);

    // Release from Quarantine Pod when 45s penalty expires
    if (p.quarantineUntil > 0 && now >= p.quarantineUntil) {
      p.quarantineUntil = 0;
      p.x = MAP.EMERGENCY_BUTTON.x;
      p.y = MAP.EMERGENCY_BUTTON.y + 85;
      sendToast(p, 'Karantina süren doldu! Tekrar istasyonda serbestsin.', 'info');
    }

    // Move non-quarantined, non-vented players
    if (!isQuarantined(p, now) && !p.inVentId) {
      if (p.inputX !== 0 || p.inputY !== 0) {
        const nextX = p.x + p.inputX * PLAYER_SPEED * dt;
        const nextY = p.y + p.inputY * PLAYER_SPEED * dt;
        const resolved = MAP.resolveMovement(p.x, p.y, nextX, nextY, PLAYER_RADIUS);
        p.x = resolved.x;
        p.y = resolved.y;

        // Check floor grate footprint zones
        for (const gz of MAP.FOOTPRINT_ZONES) {
          if (Math.hypot(p.x - gz.x, p.y - gz.y) <= gz.r) {
            p.muddyUntil = now + 5500;
          }
        }
        if (now < p.muddyUntil && now - p.lastFootprintAt >= 420) {
          p.lastFootprintAt = now;
          game.footprints.push({
            id: crypto.randomUUID(),
            x: p.x,
            y: p.y + 8,
            angle: Math.atan2(p.inputY, p.inputX),
            createdAt: now,
            expiresAt: now + 8000
          });
          if (game.footprints.length > 70) game.footprints.shift();
        }

        // Check Corridor Motion & Bio-Trace Sensors
        for (const sens of MAP.CORRIDOR_SENSORS) {
          if (
            Math.abs(p.x - sens.x) <= sens.w / 2 + 12 &&
            Math.abs(p.y - sens.y) <= sens.h / 2 + 12
          ) {
            const lastTouched = p.sensorTouchMap[sens.id] || 0;
            if (now - lastTouched > 4500) {
              p.sensorTouchMap[sens.id] = now;
              const isBio = p.role === 'crew' && p.infectionState === 'infected';
              game.sensorLogs.unshift({
                id: crypto.randomUUID(),
                sensorId: sens.id,
                sensorName: sens.name,
                time: now,
                bioFlagAt: isBio ? now + 4000 : 0 // 4s delayed bio-trace alert!
              });
              if (game.sensorLogs.length > 10) game.sensorLogs.pop();
            }
          }
        }
      }
    }

    // Update infection incubation
    if (p.role === 'crew') {
      totalCrew++;
      if (p.infectionState === 'incubating' && now >= p.incubateUntil) {
        p.infectionState = 'infected';
      }
      if (p.infectionState === 'infected') {
        activeInfectedCrew++;
      }
    }
  }

  // Trigger delayed amber flashes on corridor bio-sensors
  for (const log of game.sensorLogs) {
    if (log.bioFlagAt > 0 && now >= log.bioFlagAt && !log.flashed) {
      log.flashed = true;
      game.sensorFlashes[log.sensorId] = now + 5000;
    }
  }

  // 2. Check Total Bio-Collapse (All Crewmates Simultaneously Infected!)
  if (totalCrew > 0 && activeInfectedCrew >= totalCrew) {
    if (game.bioCollapseUntil === 0) {
      game.bioCollapseUntil = now + 15000; // 15s final alarm!
      addSystemChat('KRİTİK SALGIN ALARMI: Tüm mürettebat enfekte! 15 sn içinde Revirde arının veya Acil Toplantı çağırın!', 'danger');
    } else if (now >= game.bioCollapseUntil) {
      endMatch('impostor', 'Tüm mürettebat enfekte oldu ve biyolojik salgın istasyonu ele geçirdi!');
      return;
    }
  } else if (game.bioCollapseUntil > 0 && activeInfectedCrew < totalCrew) {
    game.bioCollapseUntil = 0;
  }

  // 3. Advance Sabotage Progress from Active Hidden Viruses & Crises
  let sabotageRate = 0;
  sabotageRate += game.activeViruses.length * 0.95; // +0.95%/sec per active virus
  if (game.crisis) {
    sabotageRate += game.crisis.type === 'reactor' ? 1.75 : 0.32;
  }
  if (sabotageRate > 0) {
    game.sabotageProgress = Math.min(100, game.sabotageProgress + sabotageRate * dt);
  }

  // Prune expired forensic clues & footprints
  game.clues = game.clues.filter(c => c.expiresAt > now);
  game.footprints = game.footprints.filter(f => f.expiresAt > now);

  checkWinConditions();
  broadcastLobbyOrState();
}, 50);

// ============================================================================
// ANTI-CHEAT PERSONALIZED STATE SERIALIZER
// ============================================================================
function broadcastLobbyOrState() {
  const now = Date.now();
  const taskStats = getTaskStats();
  const someoneWatchingCctv =
    game.phase === 'playing' &&
    (!game.crisis || game.crisis.type !== 'lights') &&
    [...game.players.values()].some(p => p.watchingCctv && !isQuarantined(p, now));

  let totalCrew = 0;
  let activeInfectedCrew = 0;
  for (const p of game.players.values()) {
    if (p.role === 'crew') {
      totalCrew++;
      if (p.infectionState === 'infected') activeInfectedCrew++;
    }
  }
  // Global station bio-warning triggers when >=2 crewmates are active-infected
  const bioWarningLevel = game.bioCollapseUntil > 0 ? 2 : (activeInfectedCrew >= Math.max(2, totalCrew - 1) ? 1 : 0);

  for (const viewer of game.players.values()) {
    if (viewer.isBot || !viewer.connected || !viewer.client) continue;

    const isImpostor = viewer.role === 'impostor';
    const lightsOut = game.crisis && game.crisis.type === 'lights';
    const visionRadius = isImpostor ? 440 : (lightsOut ? 145 : 350);

    // Filter visible players during gameplay so walls & vents truly hide players!
    const serializedPlayers = [];
    for (const p of game.players.values()) {
      const pQuarantined = isQuarantined(p, now);
      let visible = true;

      if (game.phase === 'playing' && p.id !== viewer.id) {
        if (p.inVentId) {
          visible = false;
        } else {
          const dist = Math.hypot(p.x - viewer.x, p.y - viewer.y);
          const directSight = dist <= visionRadius && MAP.hasLineOfSight(viewer.x, viewer.y, p.x, p.y);
          let cctvSight = false;
          if (viewer.watchingCctv && !lightsOut) {
            cctvSight = MAP.CAMERAS.some(
              cam => Math.abs(p.x - cam.x) <= cam.viewW / 2 && Math.abs(p.y - cam.y) <= cam.viewH / 2
            );
          }
          visible = directSight || cctvSight;
        }
      }

      serializedPlayers.push({
        id: p.id,
        name: p.name,
        colorId: p.colorId,
        colorHex: p.colorHex,
        colorName: p.colorName,
        isBot: p.isBot,
        connected: p.connected,
        quarantinedRem: pQuarantined ? Math.ceil((p.quarantineUntil - now) / 1000) : 0,
        visible,
        x: visible ? Math.round(p.x) : null,
        y: visible ? Math.round(p.y) : null,
        facing: p.facing,
        inVentId: p.id === viewer.id ? p.inVentId : null,
        // Role & infection state ONLY leaked to Impostor or at End Screen!
        role: (game.phase === 'ended' || p.id === viewer.id) ? p.role : undefined,
        infectionView: (isImpostor || game.phase === 'ended') ? p.infectionState : undefined,
        hasVoted: game.meeting ? Boolean(game.meeting.votes[p.id]) : false
      });
    }

    // Filter hidden viruses so Crew only sees room-level or proximity clues when appropriate
    const visibleViruses = game.activeViruses.map(v => {
      const ageMs = now - v.plantedAt;
      const near = Math.hypot(v.x - viewer.x, v.y - viewer.y) <= 135;
      if (isImpostor || near || ageMs >= 20000) {
        return {
          id: v.id,
          nodeId: v.nodeId,
          roomName: v.roomName,
          x: v.x,
          y: v.y,
          revealed: true,
          canDefuse: Math.hypot(v.x - viewer.x, v.y - viewer.y) <= 105
        };
      }
      if (ageMs >= 10000) {
        return {
          id: v.id,
          revealed: false,
          warningOnly: true
        };
      }
      return null;
    }).filter(Boolean);

    // Nearby forensic clues
    const nearbyClues = game.clues
      .filter(c => Math.hypot(c.x - viewer.x, c.y - viewer.y) <= 185)
      .map(c => ({
        id: c.id,
        type: c.type,
        x: c.x,
        y: c.y,
        label: c.label,
        ageSec: Math.max(1, Math.round((now - c.createdAt) / 1000))
      }));

    // Nearby footprints
    const nearbyFootprints = game.footprints
      .filter(f => Math.hypot(f.x - viewer.x, f.y - viewer.y) <= visionRadius)
      .map(f => ({
        x: Math.round(f.x),
        y: Math.round(f.y),
        angle: Number(f.angle.toFixed(2)),
        alpha: Number(Math.max(0.12, (f.expiresAt - now) / 8000).toFixed(2))
      }));

    // Navigasyon motion sensor logs (bioFlag only visible once 4s delay has passed)
    const publicSensorLogs = game.sensorLogs.slice(0, 7).map(l => ({
      sensorName: l.sensorName,
      agoSec: Math.max(1, Math.round((now - l.time) / 1000)),
      bioTrace: l.bioFlagAt > 0 && now >= l.bioFlagAt
    }));

    const activeSensorFlashes = {};
    for (const [sid, until] of Object.entries(game.sensorFlashes)) {
      if (until > now) activeSensorFlashes[sid] = true;
    }

    sendJson(viewer.client, {
      type: 'state',
      now,
      phase: game.phase,
      hostId: game.hostId,
      suitColors: SUIT_COLORS,
      me: {
        id: viewer.id,
        role: viewer.role,
        x: Math.round(viewer.x),
        y: Math.round(viewer.y),
        inVentId: viewer.inVentId,
        watchingCctv: viewer.watchingCctv,
        quarantinedRem: isQuarantined(viewer, now) ? Math.ceil((viewer.quarantineUntil - now) / 1000) : 0,
        hasEmergencyBtn: viewer.hasEmergencyBtn,
        visionRadius,
        tasks: viewer.tasks,
        cooldowns: {
          scan: Math.max(0, Math.ceil((viewer.scanCooldownUntil - now) / 1000)),
          cureStation: Math.max(0, Math.ceil((game.cureCooldownUntil - now) / 1000)),
          emergency: Math.max(0, Math.ceil((game.emergencyAvailableAt - now) / 1000)),
          infect: isImpostor ? Math.max(0, Math.ceil((viewer.infectCooldownUntil - now) / 1000)) : 0,
          virus: isImpostor ? Math.max(0, Math.ceil((viewer.virusCooldownUntil - now) / 1000)) : 0,
          crisis: isImpostor ? Math.max(0, Math.ceil((viewer.crisisCooldownUntil - now) / 1000)) : 0,
          vent: isImpostor ? Math.max(0, Math.ceil((viewer.ventCooldownUntil - now) / 1000)) : 0
        }
      },
      players: serializedPlayers,
      taskStats,
      sabotageProgress: Number(game.sabotageProgress.toFixed(1)),
      wrongVotes: game.wrongVotes,
      maxWrongVotes: game.maxWrongVotes,
      crisis: game.crisis ? { type: game.crisis.type, elapsedSec: Math.floor((now - game.crisis.startedAt) / 1000) } : null,
      bioWarningLevel,
      bioCollapseRem: game.bioCollapseUntil > 0 ? Math.max(0, Math.ceil((game.bioCollapseUntil - now) / 1000)) : 0,
      cctvLedActive: someoneWatchingCctv,
      scannerPulseActive: game.scannerPulseUntil > now,
      viruses: visibleViruses,
      clues: nearbyClues,
      footprints: nearbyFootprints,
      sensorLogs: publicSensorLogs,
      sensorFlashes: activeSensorFlashes,
      meeting: game.meeting ? {
        callerName: game.meeting.callerName,
        reason: game.meeting.reason,
        suddenDeathBio: game.meeting.suddenDeathBio,
        remSec: Math.max(0, Math.ceil((game.meeting.endsAt - now) / 1000)),
        myVote: game.meeting.votes[viewer.id] || null,
        result: game.meeting.result
      } : null,
      winner: game.winner,
      chat: game.chat.slice(-30)
    });
  }
}

server.listen(PORT, '0.0.0.0', () => {
  const lanUrls = getLanUrls(PORT);
  console.log('\n============================================================');
  console.log('  🚀 KARANTİNA-4 : 4 KİŞİLİK HAİN KİM SUNUCUSU AKTİF!');
  console.log('============================================================');
  console.log(`  Bu bilgisayardan açmak için : http://localhost:${PORT}`);
  if (lanUrls.length > 0) {
    console.log('  Aynı Wi-Fi / LAN ağındaki telefon ve bilgisayarlardan:');
    for (const u of lanUrls) {
      console.log(`    👉 ${u}`);
    }
  }
  console.log('============================================================\n');
});
