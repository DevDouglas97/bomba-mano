const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000, MW = 45, MH = 27, MAXP = 10, PER = 5, MAXROOMS = 20;
const D = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] };
const SPL = [[2, 11], [2, 13], [2, 15], [4, 12], [4, 14]];            // spawns do time 0 (time 1 = espelho)
const SP = [...SPL, ...SPL.map(([x, y]) => [MW - 1 - x, y])];

// arquivos que precisam responder na raiz do site (verificação do Google Search
// Console, robots.txt e sitemap.xml); qualquer outro caminho continua servindo o jogo
const STATIC = {
  '/google46d422878e071b29.html': ['google46d422878e071b29.html', 'text/html; charset=utf-8'],
  '/robots.txt': ['robots.txt', 'text/plain; charset=utf-8'],
  '/sitemap.xml': ['sitemap.xml', 'application/xml; charset=utf-8'],
};
const srv = http.createServer((q, r) => {
  const [file, type] = STATIC[q.url.split('?')[0]] || ['index.html', 'text/html; charset=utf-8'];
  fs.readFile(path.join(__dirname, file), (e, d) => {
    if (e) { r.writeHead(500); return r.end('erro'); }
    r.writeHead(200, { 'Content-Type': type }); r.end(d);
  });
});
const wss = new WebSocketServer({ server: srv });

// Salas: cada uma é uma partida independente, identificada por um código de 4 caracteres.
// Tudo vive na memória; sala vazia é apagada.
const rooms = new Map();
function newRoom() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // sem I, L, O, 0, 1 (confundem na hora de ditar)
  let code;
  do { code = [...Array(4)].map(() => abc[Math.floor(Math.random() * abc.length)]).join(''); } while (rooms.has(code));
  const room = { code, slots: Array(MAXP).fill(null), G: null, phase: 'lobby', msg: '', namesDirty: true, fillBots: true, bots: {} };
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

// ===== BOTS (nível mediano) =====
// Reagem com um pequeno atraso, às vezes hesitam, fogem das próprias bombas e
// procuram inimigos, blocos e itens — mas não jogam perfeito.
// nomes simples: Bot 1, Bot 2, ... na ordem em que completam os times
function placeBomb(room, i, p) {
  if (room.phase != 'play' || !p.alive || p.placed >= p.nb || room.G.bombs.some(b => b.x == p.x && b.y == p.y)) return false;
  room.G.bombs.push({ x: p.x, y: p.y, t: 2500, r: p.r, o: i, tm: p.team }); p.placed++;
  return true;
}
// casas que vão pegar fogo em breve (chamas atuais + alcance das bombas)
function dangerMap(room, extra, maxT) {
  const { g, bombs, flames } = room.G, danger = new Set(flames.map(f => f.x + ',' + f.y));
  for (const b of extra ? [...bombs, extra] : bombs) {
    if (maxT && b !== extra && b.t > maxT) continue;   // bomba longe de explodir não trava o avanço
    danger.add(b.x + ',' + b.y);
    for (const [dx, dy] of Object.values(D)) for (let i = 1; i <= b.r; i++) {
      const x = b.x + dx * i, y = b.y + dy * i, v = g[y][x];
      if (v === 1) break;
      danger.add(x + ',' + y);
      if (v === 2 || v === 3) break;
    }
  }
  return danger;
}
// busca em largura: devolve o primeiro passo até a casa-alvo mais perto
function bfs(room, sx, sy, isTarget, danger) {
  const { g, bombs } = room.G, seen = new Map([[sx + ',' + sy, null]]), q = [[sx, sy, 0]];
  while (q.length) {
    const [x, y, dist] = q.shift();
    if (dist > 0 && isTarget(x, y)) {
      let k = x + ',' + y, first = null;
      while (seen.get(k)) { first = seen.get(k); k = first.px + ',' + first.py; }
      return { dir: first.dir, dist, x, y };
    }
    if (dist >= 80) continue;   // o mapa tem 45 de largura: precisa enxergar o outro lado
    for (const [dir, [dx, dy]] of Object.entries(D)) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny, v = g[ny] && g[ny][nx];
      if (seen.has(k) || (v !== 0 && v !== 3)) continue;
      if (bombs.some(b => b.x == nx && b.y == ny)) continue;
      if (danger && danger.has(k) && !isTarget(nx, ny)) continue;
      seen.set(k, { px: x, py: y, dir }); q.push([nx, ny, dist + 1]);
    }
  }
  return null;
}
function botThink(room, i, p) {
  const { g, items, pl } = room.G;
  const danger = dangerMap(room);                    // perigo total: para fugir e plantar
  const soon = dangerMap(room, null, 1100);          // perigo iminente: para escolher caminho
  const flee = () => {
    const dg = dangerMap(room), safe = (x, y) => !dg.has(x + ',' + y);
    const s = bfs(room, p.x, p.y, safe, dg) || bfs(room, p.x, p.y, safe);
    p.dir = s ? s.dir : null;
  };
  if (danger.has(p.x + ',' + p.y)) return flee();
  if (Math.random() < .08) { p.dir = Math.random() < .5 ? null : 'udlr'[Math.floor(Math.random() * 4)]; return; }  // hesitação rara
  const enemies = pl.filter(q => q && q.alive && q.team != p.team);
  const foe = bfs(room, p.x, p.y, (x, y) => enemies.some(q => q.x == x && q.y == y), soon);
  const aligned = enemies.some(q => (q.x == p.x || q.y == p.y) && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) >= 1 && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) <= p.r &&
    ![...Array(Math.abs(q.x - p.x) + Math.abs(q.y - p.y) - 1)].some((_, k) =>
      g[p.y + Math.sign(q.y - p.y) * (k + 1)][p.x + Math.sign(q.x - p.x) * (k + 1)] >= 1));
  const nearBlock = Object.values(D).some(([dx, dy]) => g[p.y + dy][p.x + dx] === 2);
  const nearEnemy = enemies.some(q => Math.abs(q.x - p.x) + Math.abs(q.y - p.y) <= 1);
  const teamBombs = room.G.bombs.filter(b => b.tm == p.team).length;
  // planta para atacar; bloco só quando ele está no caminho (sem rota até o inimigo)
  if (p.bombCd <= 0 && teamBombs < 2 && (aligned || nearEnemy || (nearBlock && !foe && Math.random() < .7))) {
    const dg = dangerMap(room, { x: p.x, y: p.y, r: p.r, t: 0 });
    const esc = bfs(room, p.x, p.y, (x, y) => !dg.has(x + ',' + y));   // atravessa o perigo para sair dele
    if (esc && esc.dist <= 5 && placeBomb(room, i, p)) { p.bombCd = 4400 + Math.random() * 2400; return flee(); }
  }
  const item = bfs(room, p.x, p.y, (x, y) => items[x + ',' + y], soon);
  if (item && item.dist <= 3) { p.dir = item.dir; return; }
  if (foe && foe.dist > 1) { p.dir = foe.dir; return; }          // caça o time oposto
  if (foe) {                                                      // colado e sem bomba: recua para o lado
    const side = Object.entries(D).filter(([, [dx, dy]]) => (g[p.y + dy][p.x + dx] === 0 || g[p.y + dy][p.x + dx] === 3) && !danger.has((p.x + dx) + ',' + (p.y + dy)));
    p.dir = side.length ? side[Math.floor(Math.random() * side.length)][0] : null;
    return;
  }
  // sem rota até o inimigo: avança para o campo oposto, abrindo caminho
  const push = bfs(room, p.x, p.y, (x) => p.team ? x <= 14 : x >= 30, soon);
  if (push && push.dist > 0) { p.dir = push.dir; return; }
  const fwd = (x) => p.team ? x <= p.x + 2 : x >= p.x - 2;
  const block = bfs(room, p.x, p.y, (x, y) => fwd(x) && Object.values(D).some(([dx, dy]) => g[y + dy] && g[y + dy][x + dx] === 2), soon);
  if (block && block.dist > 0) { p.dir = block.dir; return; }
  const open = Object.entries(D).filter(([dir, [dx, dy]]) => (g[p.y + dy][p.x + dx] === 0 || g[p.y + dy][p.x + dx] === 3) && !soon.has((p.x + dx) + ',' + (p.y + dy)));
  const ahead = open.filter(([dir]) => p.team ? dir == 'l' : dir == 'r');
  const pool = ahead.length && Math.random() < .7 ? ahead : open;
  p.dir = pool.length ? pool[Math.floor(Math.random() * pool.length)][0] : null;
}

function start(room) {
  const g = genMap(), pl = Array(MAXP).fill(null), cnt = [0, 0];
  room.bots = {};
  room.slots.forEach((s, i) => {
    if (!s) return;
    const [sx, sy] = SPL[cnt[s.team]++];
    pl[i] = { x: s.team ? MW - 1 - sx : sx, y: sy, team: s.team, alive: true, nb: 1, r: 2, sp: 0, cd: 0, placed: 0, dir: null };
  });
  if (room.fillBots) {   // completa os dois times até 5x5 com bots
    let bi = 0;
    for (let i = 0; i < MAXP; i++) {
      if (pl[i]) continue;
      const team = cnt[0] < PER ? 0 : 1, [sx, sy] = SPL[cnt[team]++];
      pl[i] = { x: team ? MW - 1 - sx : sx, y: sy, team, alive: true, nb: 1, r: 2, sp: 0, cd: 0, placed: 0, dir: null, bot: true, think: Math.random() * 500, bombCd: 3000 };
      room.bots[i] = ['Bot ' + (++bi), team];
    }
  }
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
  pl.forEach((p, i) => {   // cérebro dos bots: pensa a cada ~250 ms
    if (!p || !p.bot || !p.alive) return;
    p.bombCd -= dt; p.think -= dt;
    if (p.think <= 0) { p.think = 300 + Math.random() * 200; botThink(room, i, p); }
  });
  for (const p of pl) {
    if (!p || !p.alive) continue;
    p.cd -= dt;
    if (p.cd <= 0 && p.dir) {
      const [dx, dy] = D[p.dir], nx = p.x + dx, ny = p.y + dy, v = g[ny][nx];
      if ((v === 0 || v === 3) && !bombs.some(b => b.x == nx && b.y == ny)) { p.x = nx; p.y = ny; p.cd = p.bot ? Math.max(95, 182 - p.sp * 25) : Math.max(70, 160 - p.sp * 25); }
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
      if (d.create || d.solo) {
        if (rooms.size >= MAXROOMS) return ws.send(JSON.stringify({ t: 'err', m: 'Muitas salas abertas, tente de novo em instantes' }));
        room = newRoom();
      } else {
        room = rooms.get(String(d.room || '').toUpperCase().trim());
        if (!room) return ws.send(JSON.stringify({ t: 'err', m: 'Sala não encontrada — confira o código' }));
      }
      const i = room.slots.findIndex(s => !s);
      if (room.phase == 'play' || i < 0) {
        if ((d.create || d.solo) && !room.slots.some(Boolean)) rooms.delete(room.code);
        return ws.send(JSON.stringify({ t: 'err', m: i < 0 ? 'Sala cheia (máx. 10)' : 'Partida em andamento, aguarde terminar' }));
      }
      const c = [0, 1].map(t => room.slots.filter(s => s && s.team == t).length);
      ws.slot = i; ws.room = room;
      room.slots[i] = { ws, name: String(d.name || 'J' + (i + 1)).slice(0, 10), team: c[0] <= c[1] ? 0 : 1 };
      room.namesDirty = true;
      ws.send(JSON.stringify({ t: 'me', i, room: room.code }));
      if (d.solo) { room.fillBots = true; start(room); }   // modo solo: entra direto, você + 9 bots
    }
    const room = ws.room;
    if (!room || ws.slot == null) return;
    const p = room.G && room.G.pl[ws.slot];
    if (d.t == 'dir' && p) p.dir = D[d.d] ? d.d : null;
    if (d.t == 'bomb' && p) placeBomb(room, ws.slot, p);
    if (d.t == 'bots' && room.phase != 'play') { room.fillBots = !room.fillBots; room.namesDirty = true; }
    if (d.t == 'team' && room.phase != 'play') {
      const s = room.slots[ws.slot], nt = 1 - s.team;
      if (room.slots.filter(x => x && x.team == nt).length < PER) { s.team = nt; room.namesDirty = true; }
    }
    if (d.t == 'start' && room.phase != 'play' && (room.fillBots || [0, 1].every(t => room.slots.some(s => s && s.team == t)))) start(room);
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
    if (room.namesDirty || room.phase != 'play') {
      base.n = room.slots.map((s, i) => s ? [s.name, s.team] : room.bots[i] || null);
      base.fill = room.fillBots;
    }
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
