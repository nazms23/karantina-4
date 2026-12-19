const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const MAP = require('./shared/mapData.js');
const createKarantinaEngine = require('./shared/gameEngine.js');

const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;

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

const ALLOWED_FILES = new Set([
  '/index.html',
  '/styles.css',
  '/client.js',
  '/shared/mapData.js',
  '/shared/gameEngine.js'
]);

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (parsedUrl.pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ port: PORT, lanUrls: getLanUrls(PORT) }));
    return;
  }

  const reqPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
  if (!ALLOWED_FILES.has(reqPath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const filePath = path.join(ROOT_DIR, reqPath);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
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

// Pure Node RFC-6455 WebSocket for Offline LAN Mode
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

const engine = createKarantinaEngine(MAP, sendJson);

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

  const client = { id: crypto.randomUUID(), socket, closed: false, playerId: null };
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
            engine.handleClientMessage(client, JSON.parse(full));
          } catch (_) {}
        }
      }
    }
  });

  const cleanup = () => {
    if (client.closed) return;
    client.closed = true;
    wsClients.delete(client);
    engine.handleClientDisconnect(client);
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

server.listen(PORT, '0.0.0.0', () => {
  const lanUrls = getLanUrls(PORT);
  console.log('\n============================================================');
  console.log('  🚀 KARANTİNA-4 : 4 KİŞİLİK HAİN KİM SUNUCUSU AKTİF!');
  console.log('============================================================');
  console.log(`  Bu bilgisayardan açmak için : http://localhost:${PORT}`);
  if (lanUrls.length > 0) {
    console.log('  Aynı Wi-Fi / LAN ağındaki telefon ve bilgisayarlardan:');
    for (const u of lanUrls) console.log(`    👉 ${u}`);
  }
  console.log('============================================================\n');
});
