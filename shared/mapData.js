(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MAP_DATA = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const TILE = 40;
  const COLS = 56;
  const ROWS = 38;
  const WIDTH = COLS * TILE;   // 2240
  const HEIGHT = ROWS * TILE;  // 1520

  // 0 = solid wall, 1 = walkable floor, 2 = corridor floor
  const grid = Array.from({ length: ROWS }, () => new Uint8Array(COLS));

  function carve(tx, ty, tw, th, val) {
    for (let y = ty; y < ty + th; y++) {
      if (y <= 0 || y >= ROWS - 1) continue;
      for (let x = tx; x < tx + tw; x++) {
        if (x <= 0 || x >= COLS - 1) continue;
        grid[y][x] = val;
      }
    }
  }

  const ROOMS = [
    {
      id: 'merkez',
      name: 'MERKEZ MEYDAN',
      shortName: 'Merkez',
      color: '#1e293b',
      accent: '#38bdf8',
      tx: 20, ty: 3, tw: 16, th: 11
    },
    {
      id: 'revir',
      name: 'REVİR & BİYO-LAB',
      shortName: 'Revir',
      color: '#132a2e',
      accent: '#2dd4bf',
      tx: 4, ty: 3, tw: 11, th: 9
    },
    {
      id: 'motor',
      name: 'MOTOR DAİRESİ',
      shortName: 'Motor',
      color: '#2a1c19',
      accent: '#fb923c',
      tx: 41, ty: 3, tw: 11, th: 9
    },
    {
      id: 'guvenlik',
      name: 'GÜVENLİK (CCTV)',
      shortName: 'Güvenlik',
      color: '#1e1b38',
      accent: '#a78bfa',
      tx: 4, ty: 16, tw: 10, th: 8
    },
    {
      id: 'navigasyon',
      name: 'NAVİGASYON & SENSÖR',
      shortName: 'Navigasyon',
      color: '#17253b',
      accent: '#60a5fa',
      tx: 42, ty: 15, tw: 11, th: 9
    },
    {
      id: 'reaktor',
      name: 'REAKTÖR ÇEKİRDEĞİ',
      shortName: 'Reaktör',
      color: '#2c1521',
      accent: '#f43f5e',
      tx: 3, ty: 27, tw: 12, th: 9
    },
    {
      id: 'elektrik',
      name: 'ELEKTRİK SANTRALİ',
      shortName: 'Elektrik',
      color: '#292314',
      accent: '#facc15',
      tx: 21, ty: 26, tw: 14, th: 10
    },
    {
      id: 'iletisim',
      name: 'İLETİŞİM & DEPO',
      shortName: 'İletişim',
      color: '#192822',
      accent: '#4ade80',
      tx: 41, ty: 27, tw: 12, th: 9
    }
  ];

  // Carve rooms
  for (const r of ROOMS) {
    carve(r.tx, r.ty, r.tw, r.th, 1);
    r.x = r.tx * TILE;
    r.y = r.ty * TILE;
    r.w = r.tw * TILE;
    r.h = r.th * TILE;
    r.cx = r.x + r.w / 2;
    r.cy = r.y + r.h / 2;
  }

  // Carve corridors (all 3-4 tiles = 120-160px wide for comfortable movement)
  const CORRIDORS = [
    // Kuzeybatı: Revir <-> Merkez
    { tx: 15, ty: 6, tw: 5, th: 3, name: 'Kuzeybatı Koridoru' },
    // Kuzeydoğu: Merkez <-> Motor
    { tx: 36, ty: 6, tw: 5, th: 3, name: 'Kuzeydoğu Koridoru' },
    // Batı Üst: Revir <-> Güvenlik
    { tx: 8, ty: 12, tw: 3, th: 4, name: 'Batı Üst Geçidi' },
    // Batı Alt: Güvenlik <-> Reaktör
    { tx: 8, ty: 24, tw: 3, th: 3, name: 'Batı Alt Geçidi' },
    // Doğu Üst: Motor <-> Navigasyon
    { tx: 45, ty: 12, tw: 3, th: 3, name: 'Doğu Üst Geçidi' },
    // Doğu Alt: Navigasyon <-> İletişim
    { tx: 45, ty: 24, tw: 3, th: 3, name: 'Doğu Alt Geçidi' },
    // Merkez Güney Çıkışı -> Orta Omurga
    { tx: 26, ty: 14, tw: 4, th: 5, name: 'Merkez Güney Kapısı' },
    // Orta Yatay Omurga: Güvenlik <-> Merkez Altı <-> Navigasyon
    { tx: 14, ty: 18, tw: 28, th: 3, name: 'Ana Orta Koridor' },
    // Orta Omurga -> Elektrik Girişi (hafif kırımlı görüş kesici)
    { tx: 23, ty: 21, tw: 3, th: 5, name: 'Elektrik Kuzey Girişi' },
    // Güneybatı: Reaktör <-> Elektrik
    { tx: 15, ty: 30, tw: 6, th: 3, name: 'Güneybatı Reaktör Geçidi' },
    // Güneydoğu: Elektrik <-> İletişim
    { tx: 35, ty: 30, tw: 6, th: 3, name: 'Güneydoğu Depo Geçidi' }
  ];

  for (const c of CORRIDORS) {
    carve(c.tx, c.ty, c.tw, c.th, 2);
  }

  // Interior obstacles / pillars to break sightlines & add tactical cover
  const PILLARS = [
    // Merkez pillars around meeting table
    { tx: 23, ty: 6, tw: 1, th: 2 },
    { tx: 32, ty: 6, tw: 1, th: 2 },
    // Elektrik transformer bank
    { tx: 27, ty: 29, tw: 2, th: 3 },
    // Reaktör core housing
    { tx: 6, ty: 30, tw: 2, th: 2 },
    // Motor turbine block
    { tx: 46, ty: 6, tw: 2, th: 2 },
    // İletişim cargo crates
    { tx: 46, ty: 30, tw: 2, th: 2 }
  ];

  for (const p of PILLARS) {
    for (let y = p.ty; y < p.ty + p.th; y++) {
      for (let x = p.tx; x < p.tx + p.tw; x++) {
        grid[y][x] = 0;
      }
    }
  }

  // Quarantine Glass Pod inside Merkez (top-center)
  const QUARANTINE_POD = {
    x: 26 * TILE + 10,
    y: 3 * TILE + 12,
    w: 4 * TILE - 20,
    h: 2.4 * TILE,
    cx: 28 * TILE,
    cy: 4.2 * TILE
  };

  // Spawn positions around Emergency Table in Merkez
  const SPAWN_POINTS = [
    { x: 26.2 * TILE, y: 9.5 * TILE },
    { x: 29.8 * TILE, y: 9.5 * TILE },
    { x: 26.2 * TILE, y: 11.4 * TILE },
    { x: 29.8 * TILE, y: 11.4 * TILE },
    { x: 24.8 * TILE, y: 10.4 * TILE },
    { x: 31.2 * TILE, y: 10.4 * TILE }
  ];

  const EMERGENCY_BUTTON = {
    x: 28 * TILE,
    y: 9.2 * TILE,
    radius: 75,
    label: 'ACİL TOPLANTI'
  };

  const BIO_SCANNER = {
    x: 7.5 * TILE,
    y: 5.5 * TILE,
    radius: 72,
    roomId: 'revir',
    label: 'BİYO-TARAYICI & ARINDIRMA'
  };

  const CCTV_TERMINAL = {
    x: 6.5 * TILE,
    y: 18.5 * TILE,
    radius: 72,
    roomId: 'guvenlik',
    label: 'GÜVENLİK KAMERALARI'
  };

  const MOTION_TERMINAL = {
    x: 50 * TILE,
    y: 17.5 * TILE,
    radius: 72,
    roomId: 'navigasyon',
    label: 'HAREKET & BİYO SENSÖR KAYDI'
  };

  // 4 Physical CCTV Cameras watching key hallways
  const CAMERAS = [
    { id: 'cam_nw', name: 'CAM-1: Kuzeybatı (Revir-Merkez)', x: 17.5 * TILE, y: 7.5 * TILE, viewW: 420, viewH: 280 },
    { id: 'cam_mid', name: 'CAM-2: Ana Orta Kavşak', x: 25.5 * TILE, y: 19.5 * TILE, viewW: 420, viewH: 280 },
    { id: 'cam_sw', name: 'CAM-3: Güneybatı (Reaktör-Elektrik)', x: 18 * TILE, y: 31.5 * TILE, viewW: 420, viewH: 280 },
    { id: 'cam_east', name: 'CAM-4: Doğu Geçidi (Navigasyon)', x: 46.5 * TILE, y: 24.5 * TILE, viewW: 420, viewH: 280 }
  ];

  // 3 Corridor Motion & Bio-Trace Sensors
  const CORRIDOR_SENSORS = [
    { id: 'sens_west', name: 'Batı Omurga Sensörü', x: 18 * TILE, y: 19.5 * TILE, w: 56, h: 120 },
    { id: 'sens_east', name: 'Doğu Omurga Sensörü', x: 37 * TILE, y: 19.5 * TILE, w: 56, h: 120 },
    { id: 'sens_south', name: 'Güney Santral Sensörü', x: 24.5 * TILE, y: 23.5 * TILE, w: 120, h: 56 }
  ];

  // Floor grates that leave temporary muddy/oil footprints for 8s
  const FOOTPRINT_ZONES = [
    { id: 'grate_reaktor', x: 12.5 * TILE, y: 31.5 * TILE, r: 95 },
    { id: 'grate_motor', x: 43.5 * TILE, y: 7.5 * TILE, r: 95 },
    { id: 'grate_elektrik', x: 24.5 * TILE, y: 27.2 * TILE, r: 90 }
  ];

  // Hain Vent Network (triangle across bottom/mid sectors)
  const VENTS = [
    { id: 'vent_reaktor', roomName: 'Reaktör', x: 4.8 * TILE, y: 34.2 * TILE, targets: ['vent_elektrik', 'vent_iletisim'] },
    { id: 'vent_elektrik', roomName: 'Elektrik', x: 33 * TILE, y: 34.2 * TILE, targets: ['vent_reaktor', 'vent_iletisim'] },
    { id: 'vent_iletisim', roomName: 'İletişim', x: 50.5 * TILE, y: 34.2 * TILE, targets: ['vent_elektrik', 'vent_reaktor'] }
  ];

  // Hidden Virus Sabotage Terminals (Hain plants silent virus here, Crew defuses here)
  const VIRUS_NODES = [
    { id: 'vnode_elektrik', roomId: 'elektrik', roomName: 'Elektrik Santrali', x: 31.5 * TILE, y: 27.8 * TILE },
    { id: 'vnode_reaktor', roomId: 'reaktor', roomName: 'Reaktör Çekirdeği', x: 12 * TILE, y: 28.5 * TILE },
    { id: 'vnode_motor', roomId: 'motor', roomName: 'Motor Dairesi', x: 49.5 * TILE, y: 5.2 * TILE },
    { id: 'vnode_iletisim', roomId: 'iletisim', roomName: 'İletişim & Depo', x: 43 * TILE, y: 28.5 * TILE },
    { id: 'vnode_revir', roomId: 'revir', roomName: 'Revir & Biyo-Lab', x: 12.8 * TILE, y: 9.8 * TILE }
  ];

  // Major Crisis Repair Panels
  const CRISIS_PANELS = {
    lights: { id: 'fix_lights', roomId: 'elektrik', roomName: 'Elektrik', label: 'ŞALTER PANELİ (IŞIK TAMİRİ)', x: 22.8 * TILE, y: 33.5 * TILE, radius: 75 },
    reactor: { id: 'fix_reactor', roomId: 'reaktor', roomName: 'Reaktör', label: 'SOĞUTMA VANASI (REAKTÖR TAMİRİ)', x: 4.8 * TILE, y: 28.8 * TILE, radius: 75 }
  };

  // Crew Tasks Pool (8 distinct interactive locations across all 8 rooms)
  const TASKS = [
    { id: 'task_merkez_filtre', roomId: 'merkez', roomName: 'Merkez', title: 'Hava Filtresi Kalibrasyonu', type: 'slider', x: 21.8 * TILE, y: 12.2 * TILE },
    { id: 'task_revir_numune', roomId: 'revir', roomName: 'Revir', title: 'Biyo-Numune Ayrıştırma', type: 'vials', x: 5.8 * TILE, y: 9.8 * TILE },
    { id: 'task_guvenlik_kod', roomId: 'guvenlik', roomName: 'Güvenlik', title: 'Güvenlik Protokol Şifresi', type: 'keypad', x: 11.8 * TILE, y: 22 * TILE },
    { id: 'task_reaktor_basinc', roomId: 'reaktor', roomName: 'Reaktör', title: 'Çekirdek Basınç Dolumu', type: 'hold', x: 10.5 * TILE, y: 34 * TILE },
    { id: 'task_elektrik_kablo', roomId: 'elektrik', roomName: 'Elektrik', title: 'Güç Kablolarını Eşleştir', type: 'wires', x: 29.8 * TILE, y: 34 * TILE },
    { id: 'task_motor_yakit', roomId: 'motor', roomName: 'Motor', title: 'İtici Yakıt Aktarımı', type: 'hold', x: 49.8 * TILE, y: 10 * TILE },
    { id: 'task_nav_rota', roomId: 'navigasyon', roomName: 'Navigasyon', title: 'Yörünge Frekans Hizalama', type: 'slider', x: 50.5 * TILE, y: 21.8 * TILE },
    { id: 'task_iletisim_veri', roomId: 'iletisim', roomName: 'İletişim', title: 'Şifreli Veri Paketi Gönder', type: 'keypad', x: 50.5 * TILE, y: 28.8 * TILE }
  ];

  // Build wall collision segments / edges between walkable (>0) and solid (0) tiles
  // Also extract merged wall segments for fast 2D visibility shadow casting
  const wallEdges = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (grid[y][x] === 0) continue;
      const px = x * TILE;
      const py = y * TILE;
      // Top edge
      if (y === 0 || grid[y - 1][x] === 0) {
        wallEdges.push({ x1: px, y1: py, x2: px + TILE, y2: py, dir: 'H' });
      }
      // Bottom edge
      if (y === ROWS - 1 || grid[y + 1][x] === 0) {
        wallEdges.push({ x1: px, y1: py + TILE, x2: px + TILE, y2: py + TILE, dir: 'H' });
      }
      // Left edge
      if (x === 0 || grid[y][x - 1] === 0) {
        wallEdges.push({ x1: px, y1: py, x2: px, y2: py + TILE, dir: 'V' });
      }
      // Right edge
      if (x === COLS - 1 || grid[y][x + 1] === 0) {
        wallEdges.push({ x1: px + TILE, y1: py, x2: px + TILE, y2: py + TILE, dir: 'V' });
      }
    }
  }

  // Merge collinear contiguous wall edges to reduce raycast segment count (~600 -> ~75 segments!)
  function mergeEdges(edges) {
    const horiz = edges.filter(e => e.dir === 'H').sort((a, b) => (a.y1 - b.y1) || (a.x1 - b.x1));
    const vert = edges.filter(e => e.dir === 'V').sort((a, b) => (a.x1 - b.x1) || (a.y1 - b.y1));
    const merged = [];

    for (const e of horiz) {
      const last = merged[merged.length - 1];
      if (last && last.dir === 'H' && last.y1 === e.y1 && last.x2 === e.x1) {
        last.x2 = e.x2;
      } else {
        merged.push({ ...e });
      }
    }
    const hCount = merged.length;
    for (const e of vert) {
      const last = merged.length > hCount ? merged[merged.length - 1] : null;
      if (last && last.dir === 'V' && last.x1 === e.x1 && last.y2 === e.y1) {
        last.y2 = e.y2;
      } else {
        merged.push({ ...e });
      }
    }
    return merged;
  }

  const WALL_SEGMENTS = mergeEdges(wallEdges);

  function isWalkableTile(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= COLS || ty >= ROWS) return false;
    return grid[ty][tx] > 0;
  }

  // Smooth circle-vs-tile-grid collision resolver (allows sliding smoothly along walls!)
  function resolveMovement(oldX, oldY, newX, newY, radius) {
    let x = resolveAxisX(newX, oldY, radius);
    let y = resolveAxisY(x, newY, radius);
    return { x, y };
  }

  function resolveAxisX(x, y, r) {
    const minTx = Math.floor((x - r) / TILE);
    const maxTx = Math.floor((x + r) / TILE);
    const minTy = Math.floor((y - r) / TILE);
    const maxTy = Math.floor((y + r) / TILE);

    let rx = x;
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (!isWalkableTile(tx, ty)) {
          const rectX = tx * TILE;
          const rectY = ty * TILE;
          const closestX = Math.max(rectX, Math.min(rx, rectX + TILE));
          const closestY = Math.max(rectY, Math.min(y, rectY + TILE));
          const dx = rx - closestX;
          const dy = y - closestY;
          const distSq = dx * dx + dy * dy;
          if (distSq < r * r) {
            const dist = Math.sqrt(distSq) || 0.001;
            const overlap = r - dist;
            rx += (dx / dist) * overlap;
          }
        }
      }
    }
    return rx;
  }

  function resolveAxisY(x, y, r) {
    const minTx = Math.floor((x - r) / TILE);
    const maxTx = Math.floor((x + r) / TILE);
    const minTy = Math.floor((y - r) / TILE);
    const maxTy = Math.floor((y + r) / TILE);

    let ry = y;
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (!isWalkableTile(tx, ty)) {
          const rectX = tx * TILE;
          const rectY = ty * TILE;
          const closestX = Math.max(rectX, Math.min(x, rectX + TILE));
          const closestY = Math.max(rectY, Math.min(ry, rectY + TILE));
          const dx = x - closestX;
          const dy = ry - closestY;
          const distSq = dx * dx + dy * dy;
          if (distSq < r * r) {
            const dist = Math.sqrt(distSq) || 0.001;
            const overlap = r - dist;
            ry += (dy / dist) * overlap;
          }
        }
      }
    }
    return ry;
  }

  // Fast tile-DDA line-of-sight check between two points (so nobody sees or infects through walls!)
  function hasLineOfSight(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    const steps = Math.ceil(dist / (TILE * 0.45));
    if (steps <= 1) return true;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const tx = Math.floor((x1 + dx * t) / TILE);
      const ty = Math.floor((y1 + dy * t) / TILE);
      if (!isWalkableTile(tx, ty)) return false;
    }
    return true;
  }

  function getRoomAt(x, y) {
    for (const r of ROOMS) {
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        return r;
      }
    }
    for (const c of CORRIDORS) {
      const cx = c.tx * TILE;
      const cy = c.ty * TILE;
      if (x >= cx && x <= cx + c.tw * TILE && y >= cy && y <= cy + c.th * TILE) {
        return { id: 'koridor', name: c.name, shortName: 'Koridor' };
      }
    }
    return { id: 'koridor', name: 'İstasyon Koridoru', shortName: 'Koridor' };
  }

  return {
    TILE,
    COLS,
    ROWS,
    WIDTH,
    HEIGHT,
    grid,
    ROOMS,
    CORRIDORS,
    PILLARS,
    QUARANTINE_POD,
    SPAWN_POINTS,
    EMERGENCY_BUTTON,
    BIO_SCANNER,
    CCTV_TERMINAL,
    MOTION_TERMINAL,
    CAMERAS,
    CORRIDOR_SENSORS,
    FOOTPRINT_ZONES,
    VENTS,
    VIRUS_NODES,
    CRISIS_PANELS,
    TASKS,
    WALL_SEGMENTS,
    isWalkableTile,
    resolveMovement,
    hasLineOfSight,
    getRoomAt
  };
});
