const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000, MW = 45, MH = 27, MAXP = 10, PER = 5, MAXROOMS = 20;
const D = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] };
const SPL = [[2, 11], [2, 13], [2, 15], [4, 12], [4, 14]];            // spawns do time 0 (time 1 = espelho)
const SP = [...SPL, ...SPL.map(([x, y]) => [MW - 1 - x, y])];

const srv = http.createServer((q, r) => fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
  if (e) { r.writeHead(500); return r.end('erro'); }
  r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(d);
}));
const wss = new WebSocketServer({ server: srv });

// Salas: cada uma é uma partida independente, identificada por um código de 4 caracteres.
// Tudo vive na memória; sala vazia é apagada.
const rooms = new Map();
function newRoom() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // sem I, L, O, 0, 1 (confundem na hora de ditar)
  let code;
  do { code = [...Array(4)].map(() => abc[Math.floor(Math.random() * abc.length)]).join(''); } while (rooms.has(code));
  const room = { code, slots: Array(MAXP).fill(null), G: null, phase: 'lobby', msg: '', namesDirty: true };
  rooms.set(code, room);
  return room;
}

// Códigos: 0 chão, 1 parede, 2 bloco destrutível, 3 esconderijo (mato/duna)
function genMap() {
  const g = [...Array(MH)].map(() => Array(MW).fill(0));
  const wx = [11, 22, 33], wy = [9, 18], dr = [[4, 5], [13, 14], [22, 23]], dc = [[5, 6], [16, 17], [27, 28], [38, 39]];
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++)
    if (x == 0 || y == 0 || x == MW - 1 || y == MH - 1 || wx.includes(x) || wy.includes(y)) g[y][x] = 1;
  const door = [];
  for (const x of wx) for (const r of dr) for (const y of r) { g[y][x] = 0; door.push([x, y]); }
  for (const y of wy) for (const c of dc) for (const x of c) { g[y][x] = 0; door.push([x, y]); }
  const near = (x, y, pts) => pts.some(([a, b]) => Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1);
  for (let y = 1; y < MH - 1; y++) for (let x = 1; x <= 21; x++) {
    if (g[y][x] === 1) continue;
    if (near(x, y, door) || near(x, y, SP)) { g[y][x] = 0; continue; }
    const r = Math.random();
    g[y][x] = (x % 2 == 0 && y % 2 == 0 && r < .3) ? 1 : r < .5 ? 2 : r < .68 ? 3 : 0;
  }
  for (let y = 0; y < MH; y++) for (let x = 0; x < 22; x++) g[y][MW - 1 - x] = g[y][x];   // espelho = justo
  return g;
}

function start(room) {
  const g = genMap(), pl = Array(MAXP).fill(null), cnt = [0, 0];
  room.slots.forEach((s, i) => {
    if (!s) return;
    const [sx, sy] = SPL[cnt[s.team]++];
    pl[i] = { x: s.team ? MW - 1 - sx : sx, y: sy, team: s.team, alive: true, nb: 1, r: 2, sp: 0, cd: 0, placed: 0, dir: null };
  });
  room.G = { g, items: {}, bombs: [], flames: [], pl, ec: [], ei: [] };
  room.phase = 'play'; room.msg = ''; room.namesDirty = true;
  const m = JSON.stringify({ t: 'map', g: g.map(r => r.join('')).join('') });
  room.slots.forEach(s => s && s.ws.send(m));
}

function explode(room, b) {
  const { g, items, bombs, flames, pl } = room.G;
  bombs.splice(bombs.indexOf(b), 1);
  if (pl[b.o]) pl[b.o].placed--;
  const F = (x, y) => flames.push({ x, y, t: 400, o: b.o, tm: b.tm });
  F(b.x, b.y);
  for (const [dx, dy] of Object.values(D)) for (let i = 1; i <= b.r; i++) {
    const x = b.x + dx * i, y = b.y + dy * i, v = g[y][x];
    if (v === 1) break;
    F(x, y);
    if (items[x + ',' + y]) { delete items[x + ',' + y]; room.G.ei.push([x, y, '']); }
    if (v === 2 || v === 3) {
      g[y][x] = 0; room.G.ec.push([x, y, 0]);
      if (v === 2 && Math.random() < .35) { const L = 'BRS'[Math.floor(Math.random() * 3)]; items[x + ',' + y] = L; room.G.ei.push([x, y, L]); }
      break;
    }
    const ob = bombs.find(o => o.x == x && o.y == y); if (ob) ob.t = 0;
  }
}

function update(room, dt) {
  const { g, items, bombs, pl } = room.G;
  for (const p of pl) {
    if (!p || !p.alive) continue;
    p.cd -= dt;
    if (p.cd <= 0 && p.dir) {
      const [dx, dy] = D[p.dir], nx = p.x + dx, ny = p.y + dy, v = g[ny][nx];
      if ((v === 0 || v === 3) && !bombs.some(b => b.x == nx && b.y == ny)) { p.x = nx; p.y = ny; p.cd = Math.max(70, 160 - p.sp * 25); }
    }
    const k = p.x + ',' + p.y, it = items[k];
    if (it) { if (it == 'B') p.nb++; if (it == 'R') p.r++; if (it == 'S') p.sp++; delete items[k]; room.G.ei.push([p.x, p.y, '']); }
  }
  for (const b of bombs) b.t -= dt;
  let again = true;
  while (again) { again = false; for (const b of bombs.slice()) if (b.t <= 0) { explode(room, b); again = true; } }
  for (const f of room.G.flames) f.t -= dt;
  room.G.flames = room.G.flames.filter(f => f.t > 0);
  // fogo amigo desligado: só mata inimigos e o próprio dono da bomba
  pl.forEach((p, i) => { if (p && p.alive && room.G.flames.some(f => f.x == p.x && f.y == p.y && (f.tm != p.team || f.o == i))) p.alive = false; });
  const al = [0, 1].map(t => pl.filter(p => p && p.alive && p.team == t).length);
  if (!al[0] || !al[1]) {
    room.phase = 'over'; room.namesDirty = true;
    room.msg = al[0] ? 'Time Vermelho venceu! 🏆' : al[1] ? 'Time Azul venceu! 🏆' : 'Empate!';
  }
}

// o que cada time enxerga: inimigo em esconderijo só aparece se um aliado vivo estiver colado nele
function view(room, team) {
  const al = room.G.pl.filter(p => p && p.alive && p.team == team);
  return room.G.pl.map((p, i) => p && p.alive && (p.team == team || room.G.g[p.y][p.x] !== 3 ||
    al.some(a => Math.hypot(a.x - p.x, a.y - p.y) <= 1.5)) ? [i, p.team, p.x, p.y] : null).filter(Boolean);
}

wss.on('connection', ws => {
  // estado inicial para o cliente sair do "Conectando…" e mostrar a tela de criar/entrar em sala
  ws.send(JSON.stringify({ t: 's', phase: 'lobby', msg: '', n: [], p: [] }));
  ws.on('message', m => {
    let d; try { d = JSON.parse(m); } catch { return; }
    if (d.t == 'join' && ws.slot == null) {
      let room;
      if (d.create) {
        if (rooms.size >= MAXROOMS) return ws.send(JSON.stringify({ t: 'err', m: 'Muitas salas abertas, tente de novo em instantes' }));
        room = newRoom();
      } else {
        room = rooms.get(String(d.room || '').toUpperCase().trim());
        if (!room) return ws.send(JSON.stringify({ t: 'err', m: 'Sala não encontrada — confira o código' }));
      }
      const i = room.slots.findIndex(s => !s);
      if (room.phase == 'play' || i < 0) {
        if (d.create && !room.slots.some(Boolean)) rooms.delete(room.code);
        return ws.send(JSON.stringify({ t: 'err', m: i < 0 ? 'Sala cheia (máx. 10)' : 'Partida em andamento, aguarde terminar' }));
      }
      const c = [0, 1].map(t => room.slots.filter(s => s && s.team == t).length);
      ws.slot = i; ws.room = room;
      room.slots[i] = { ws, name: String(d.name || 'J' + (i + 1)).slice(0, 10), team: c[0] <= c[1] ? 0 : 1 };
      room.namesDirty = true;
      ws.send(JSON.stringify({ t: 'me', i, room: room.code }));
    }
    const room = ws.room;
    if (!room || ws.slot == null) return;
    const p = room.G && room.G.pl[ws.slot];
    if (d.t == 'dir' && p) p.dir = D[d.d] ? d.d : null;
    if (d.t == 'bomb' && p && room.phase == 'play' && p.alive && p.placed < p.nb && !room.G.bombs.some(b => b.x == p.x && b.y == p.y)) {
      room.G.bombs.push({ x: p.x, y: p.y, t: 2500, r: p.r, o: ws.slot, tm: p.team }); p.placed++;
    }
    if (d.t == 'team' && room.phase != 'play') {
      const s = room.slots[ws.slot], nt = 1 - s.team;
      if (room.slots.filter(x => x && x.team == nt).length < PER) { s.team = nt; room.namesDirty = true; }
    }
    if (d.t == 'start' && room.phase != 'play' && [0, 1].every(t => room.slots.some(s => s && s.team == t))) start(room);
  });
  ws.on('close', () => {
    const room = ws.room;
    if (!room || ws.slot == null) return;
    room.slots[ws.slot] = null; room.namesDirty = true;
    const p = room.G && room.G.pl[ws.slot]; if (p) p.alive = false;
    if (!room.slots.some(Boolean)) rooms.delete(room.code);
  });
});

// Simulação a cada 40 ms; envio do estado a cada 3 ticks (~8x/s) para economizar banda.
// Os nomes só vão junto quando mudam (entrou/saiu/trocou de time), não em todo pacote.
let last = Date.now(), tick = 0;
setInterval(() => {
  const now = Date.now(), dt = Math.min(100, now - last); last = now; tick++;
  for (const room of rooms.values()) {
    if (room.phase == 'play') update(room, dt);
    if (tick % 3) continue;
    const { G } = room;
    const base = { t: 's', phase: room.phase, msg: room.msg };
    if (room.namesDirty || room.phase != 'play') base.n = room.slots.map(s => s && [s.name, s.team]);
    if (G) {
      base.b = G.bombs.map(b => [b.x, b.y]); base.f = G.flames.map(f => [f.x, f.y, f.t > 200 ? 1 : 0]);
      base.ec = G.ec; base.ei = G.ei; base.a = [0, 1].map(t => G.pl.filter(p => p && p.alive && p.team == t).length);
    }
    const V = G ? [view(room, 0), view(room, 1)] : [[], []];
    room.slots.forEach((s, i) => {
      if (!s || s.ws.readyState !== 1) return;
      const p = G && G.pl[i];
      s.ws.send(JSON.stringify({ ...base, p: V[s.team], m: p ? [p.alive ? 1 : 0, p.nb, p.r, p.sp] : null }));
    });
    if (G) { G.ec = []; G.ei = []; }
    room.namesDirty = false;
  }
}, 40);

srv.listen(PORT, '0.0.0.0', () => console.log('Bomba Mano 5x5 rodando na porta ' + PORT));
