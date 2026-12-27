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
// Por que eles se matavam tanto (medido em simulação 5x5 só de bots: 78% das
// mortes eram suicídio): o perigo era um conjunto de casas sem relógio, então
// o bot voltava para a linha de fogo da própria bomba antes dela explodir;
// a fuga era só uma direção, e ele passava direto do canto seguro sem virar;
// explosão em cadeia não entrava na conta; e bomba de aliado (que não mata,
// fogo amigo é desligado) fazia o bot fugir para o perigo de verdade.
// Agora: perigo tem horário (com cadeia), movimento normal atravessa linha
// de fogo só com folga e nunca para dentro dela, a fuga segue o caminho
// inteiro até a casa segura e para nela, e só planta se a rota de fuga
// couber no tempo do pavio.
// Continua mediano: pensa a cada 180–300 ms, anda mais devagar que humano,
// hesita, às vezes atrasa a bomba, não enxerga inimigo escondido no mato e
// não prevê bloco destruído abrindo caminho novo para a explosão.
function placeBomb(room, i, p) {
  if (room.phase != 'play' || !p.alive || p.placed >= p.nb || room.G.bombs.some(b => b.x == p.x && b.y == p.y)) return false;
  room.G.bombs.push({ x: p.x, y: p.y, t: 2500, r: p.r, o: i, tm: p.team }); p.placed++;
  return true;
}
const botStep = p => Math.max(95, 182 - p.sp * 25);   // ms por casa (humano: 160)
function blastCells(g, b) {
  const cells = [[b.x, b.y]];
  for (const [dx, dy] of Object.values(D)) for (let i = 1; i <= b.r; i++) {
    const x = b.x + dx * i, y = b.y + dy * i, v = g[y][x];
    if (v === 1) break;
    cells.push([x, y]);
    if (v === 2 || v === 3) break;
  }
  return cells;
}
// Mapa casa -> ms até a explosão que mata ESTE bot (própria bomba ou do time
// oposto; aliado não mata). O horário já considera explosão em cadeia: bomba
// atingida pelo fogo de outra explode junto, não no pavio dela.
function lethalTimes(room, i, p, extra) {
  const { g, bombs, flames } = room.G, all = extra ? [...bombs, extra] : bombs;
  const blasts = all.map(b => blastCells(g, b));
  const eff = all.map(b => flames.some(f => f.x == b.x && f.y == b.y) ? 0 : b.t);
  let changed = true;
  while (changed) {
    changed = false;
    all.forEach((b, bi) => {
      for (const [x, y] of blasts[bi]) {
        const j = all.findIndex(o => o.x == x && o.y == y);
        if (j >= 0 && eff[j] > eff[bi]) { eff[j] = eff[bi]; changed = true; }
      }
    });
  }
  const lethal = new Map(), mark = (x, y, t) => {
    const k = x + ',' + y;
    if (!lethal.has(k) || t < lethal.get(k)) lethal.set(k, t);
  };
  for (const f of flames) if (f.tm != p.team || f.o == i) mark(f.x, f.y, f.t - 400);   // chama acesa: já explodiu
  all.forEach((b, bi) => { if (b.tm != p.team || b.o == i) for (const [x, y] of blasts[bi]) mark(x, y, eff[bi]); });
  return lethal;
}
// Busca em largura com relógio: cada passo leva `step` ms, e uma casa letal só
// pode ser atravessada se der tempo de sair antes da explosão (com margem).
// No movimento normal a margem é grande (700 ms): atravessa linha de fogo só
// com folga e nunca para dentro dela — voltar para a própria explosão, não.
function bfs(room, sx, sy, isTarget, opts = {}) {
  const { g, bombs } = room.G, lethal = opts.lethal, step = opts.step || 182;
  const margin = opts.margin ?? 200, maxDist = opts.maxDist || 80;
  const timingOk = (x, y, arrive, stay) => {
    if (!lethal) return true;
    const t = lethal.get(x + ',' + y);
    if (t === undefined) return true;
    // o primeiro passo pode ser imediato (quem estava parado anda na hora),
    // então a casa pode ser ocupada um passo antes do horário nominal
    if (arrive - step >= t + 400) return true;   // chama já apagou quando pisar
    return !opts.blockLethal && arrive + stay + margin <= t;
  };
  const dirs = Object.entries(D).sort(() => Math.random() - .5);
  const seen = new Map([[sx + ',' + sy, null]]), q = [[sx, sy, 0]];
  for (let head = 0; head < q.length; head++) {
    const [x, y, dist] = q[head];
    if (dist > 0 && isTarget(x, y) && !(opts.targetSafe && lethal && lethal.has(x + ',' + y)) &&
      timingOk(x, y, dist * step, opts.targetStay || 0)) {
      let k = x + ',' + y, first = null; const path = [[x, y]];
      while (seen.get(k)) { first = seen.get(k); path.unshift([first.px, first.py]); k = first.px + ',' + first.py; }
      path.shift();   // path = passos que faltam, sem a casa de partida
      return { dir: first.dir, dist, x, y, path };
    }
    if (dist >= maxDist) continue;
    for (const [dir, [dx, dy]] of dirs) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny, v = g[ny] && g[ny][nx];
      if (seen.has(k) || (v !== 0 && v !== 3)) continue;
      if (bombs.some(b => b.x == nx && b.y == ny)) continue;
      if (opts.blockCell && opts.blockCell[0] == nx && opts.blockCell[1] == ny) continue;
      if (!timingOk(nx, ny, (dist + 1) * step, step)) continue;
      seen.set(k, { px: x, py: y, dir }); q.push([nx, ny, dist + 1]);
    }
  }
  return null;
}
// Fugir é seguir o caminho até uma casa segura e parar nela — não é só apontar
// uma direção e torcer para virar no canto certo entre um pensamento e outro.
function flee(room, i, p, lethal) {
  const step = botStep(p);
  const safe = bfs(room, p.x, p.y, (x, y) => !lethal.has(x + ',' + y), { lethal, step, margin: 200, maxDist: 16 })
    || bfs(room, p.x, p.y, (x, y) => (lethal.get(x + ',' + y) ?? 9999) > 1000, { lethal, step, margin: 0, maxDist: 16 });
  if (safe) { p.dir = safe.dir; p.path = safe.path; p.dest = [safe.x, safe.y]; return; }
  // sem casa segura alcançável: pelo menos ganha tempo na casa que explode depois
  const { g, bombs } = room.G, here = lethal.get(p.x + ',' + p.y) ?? -1;
  const opts = Object.entries(D).map(([dir, [dx, dy]]) => ({ dir, x: p.x + dx, y: p.y + dy }))
    .filter(o => (g[o.y][o.x] === 0 || g[o.y][o.x] === 3) && !bombs.some(b => b.x == o.x && b.y == o.y))
    .sort((a, b) => (lethal.get(b.x + ',' + b.y) ?? 9999) - (lethal.get(a.x + ',' + a.y) ?? 9999));
  if (opts.length && (lethal.get(opts[0].x + ',' + opts[0].y) ?? 9999) > here) {
    p.dir = opts[0].dir; p.path = [[opts[0].x, opts[0].y]]; p.dest = [opts[0].x, opts[0].y];
  } else p.dir = null;
}
function botThink(room, i, p) {
  const { g, items, pl } = room.G, step = botStep(p);
  const lethal = lethalTimes(room, i, p);
  if (lethal.has(p.x + ',' + p.y)) {
    const onSafePath = p.path && p.path.length && p.dest && !lethal.has(p.dest[0] + ',' + p.dest[1]) &&
      p.path.every(([x, y], k) => { const t = lethal.get(x + ',' + y); return t === undefined || (k + 1) * step + step + 200 <= t; });
    if (onSafePath) return;   // já está saindo: segue o caminho em vez de replanejar e voltar
    p.path = null; p.dest = null;
    return flee(room, i, p, lethal);
  }
  p.path = null; p.dest = null;
  if (Math.random() < .05) { p.dir = null; return; }   // hesitação: para, não anda para o fogo
  const allies = pl.filter(q => q && q.alive && q.team == p.team);
  // inimigo no esconderijo só é alvo se um aliado estiver colado nele (mesma regra da tela)
  const enemies = pl.filter(q => q && q.alive && q.team != p.team &&
    (g[q.y][q.x] !== 3 || allies.some(a => Math.hypot(a.x - q.x, a.y - q.y) <= 1.5)));
  const normal = { lethal, step, margin: 700, targetSafe: true };   // atravessa linha de fogo só com folga, sem parar nela
  const foe = bfs(room, p.x, p.y, (x, y) => enemies.some(q => q.x == x && q.y == y), { ...normal, targetStay: 600 });
  const aligned = enemies.some(q => (q.x == p.x || q.y == p.y) && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) >= 1 && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) <= p.r &&
    ![...Array(Math.abs(q.x - p.x) + Math.abs(q.y - p.y) - 1)].some((_, k) =>
      g[p.y + Math.sign(q.y - p.y) * (k + 1)][p.x + Math.sign(q.x - p.x) * (k + 1)] >= 1));
  const nearBlock = Object.values(D).some(([dx, dy]) => g[p.y + dy][p.x + dx] === 2);
  const nearEnemy = enemies.some(q => Math.abs(q.x - p.x) + Math.abs(q.y - p.y) <= 1);
  const teamBombs = room.G.bombs.filter(b => b.tm == p.team).length;
  // planta para atacar; bloco só quando ele está no caminho (sem rota até o inimigo).
  // Só planta com rota de fuga que caiba no pavio, contando as outras bombas e a cadeia.
  if (p.bombCd <= 0 && teamBombs < 3 && (aligned || nearEnemy || (foe && foe.dist <= 4) || (nearBlock && (!foe || foe.dist > 8) && Math.random() < .7))) {
    const dg = lethalTimes(room, i, p, { x: p.x, y: p.y, t: 2500, r: p.r, o: i, tm: p.team });
    // armadilha: inimigo perto e sem fuga fácil da bomba que eu plantaria aqui
    // (às vezes o bot não percebe, para não jogar perfeito)
    const trap = foe && foe.dist <= 3 && Math.random() >= .25 && enemies.some(q =>
      Math.abs(q.x - p.x) + Math.abs(q.y - p.y) <= p.r + 1 &&
      !(esc => esc && esc.dist <= 3)(bfs(room, q.x, q.y, (x, y) => !dg.has(x + ',' + y),
        { lethal: dg, step: 160, margin: 0, maxDist: 8, blockCell: [p.x, p.y] })));
    if (trap || Math.random() >= .15) {   // às vezes atrasa a decisão, como gente
      const esc = bfs(room, p.x, p.y, (x, y) => !dg.has(x + ',' + y), { lethal: dg, step, margin: 350, maxDist: 6 });
      if (esc && esc.dist * step <= 1500 && placeBomb(room, i, p)) {
        p.bombCd = p.nb > 1 ? 1800 + Math.random() * 1000 : foe && foe.dist <= 5 ? 2600 + Math.random() * 1000 : 3000 + Math.random() * 1400;
        return flee(room, i, p, dg);
      }
    }
  }
  const item = bfs(room, p.x, p.y, (x, y) => items[x + ',' + y], { ...normal, targetStay: 800 });
  if (item && item.dist <= 6) { p.dir = item.dir; p.path = item.path; p.dest = [item.x, item.y]; return; }
  if (foe && foe.dist > 1) { p.dir = foe.dir; p.path = foe.path; p.dest = [foe.x, foe.y]; return; }   // caça o time oposto
  if (foe) {   // colado e sem bomba: recua para longe do inimigo, sem pisar em perigo
    const back = Object.entries(D).map(([dir, [dx, dy]]) => ({ dir, x: p.x + dx, y: p.y + dy }))
      .filter(o => (g[o.y][o.x] === 0 || g[o.y][o.x] === 3) && !lethal.has(o.x + ',' + o.y) &&
        !room.G.bombs.some(b => b.x == o.x && b.y == o.y))
      .sort((a, b) => Math.min(...enemies.map(q => Math.abs(q.x - b.x) + Math.abs(q.y - b.y))) -
        Math.min(...enemies.map(q => Math.abs(q.x - a.x) + Math.abs(q.y - a.y))));
    if (back.length) { p.dir = back[0].dir; p.path = [[back[0].x, back[0].y]]; p.dest = [back[0].x, back[0].y]; }
    else p.dir = null;
    return;
  }
  // sem rota até o inimigo: avança para o campo oposto, abrindo caminho
  const push = bfs(room, p.x, p.y, (x) => p.team ? x <= 14 : x >= 30, { ...normal, targetStay: 600 });
  if (push && push.dist > 0) { p.dir = push.dir; p.path = push.path; p.dest = [push.x, push.y]; return; }
  const fwd = (x) => p.team ? x <= p.x + 2 : x >= p.x - 2;
  const block = bfs(room, p.x, p.y, (x, y) => fwd(x) && Object.values(D).some(([dx, dy]) => g[y + dy] && g[y + dy][x + dx] === 2), { ...normal, targetStay: 600 });
  if (block && block.dist > 0) { p.dir = block.dir; p.path = block.path; p.dest = [block.x, block.y]; return; }
  const advance = bfs(room, p.x, p.y, (x) => p.team ? x <= p.x - 3 : x >= p.x + 3, { ...normal, targetStay: 600, maxDist: 10 });
  if (advance) { p.dir = advance.dir; p.path = advance.path; p.dest = [advance.x, advance.y]; return; }
  const open = Object.entries(D).map(([dir, [dx, dy]]) => ({ dir, x: p.x + dx, y: p.y + dy }))
    .filter(o => (g[o.y][o.x] === 0 || g[o.y][o.x] === 3) && !lethal.has(o.x + ',' + o.y) &&
      !room.G.bombs.some(b => b.x == o.x && b.y == o.y));
  const ahead = open.filter(o => p.team ? o.dir == 'l' : o.dir == 'r');
  const pool = ahead.length && Math.random() < .7 ? ahead : open;
  if (pool.length) {
    const o = pool[Math.floor(Math.random() * pool.length)];
    p.dir = o.dir; p.path = [[o.x, o.y]]; p.dest = [o.x, o.y];
  } else p.dir = null;
}
// Entre um pensamento e outro, o bot segue o caminho que planejou (virando nos
// cantos) e para no destino, em vez de andar reto até o próximo pensamento.
function steerBot(room, i, p) {
  if (!p.path) return;
  while (p.path.length && p.path[0][0] == p.x && p.path[0][1] == p.y) p.path.shift();
  if (!p.path.length) { p.path = null; p.dir = null; p.think = Math.min(p.think, 0); return; }
  const [nx, ny] = p.path[0], dx = nx - p.x, dy = ny - p.y, v = room.G.g[ny] && room.G.g[ny][nx];
  if (Math.abs(dx) + Math.abs(dy) != 1 || (v !== 0 && v !== 3) || room.G.bombs.some(b => b.x == nx && b.y == ny)) {
    p.path = null; p.dir = null; p.think = Math.min(p.think, 0); return;   // caminho fechou: repensa já
  }
  p.dir = Object.keys(D).find(d => D[d][0] == dx && D[d][1] == dy);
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
      pl[i] = { x: team ? MW - 1 - sx : sx, y: sy, team, alive: true, nb: 1, r: 2, sp: 0, cd: 0, placed: 0, dir: null, bot: true, think: Math.random() * 500, bombCd: 1500, path: null, dest: null };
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
  pl.forEach((p, i) => {   // cérebro dos bots: pensa a cada 180–300 ms
    if (!p || !p.bot || !p.alive) return;
    p.bombCd -= dt; p.think -= dt;
    steerBot(room, i, p);
    // reflexo: explosão iminente na casa atual, ou passo prestes a entrar no fogo
    const lethal = lethalTimes(room, i, p), here = lethal.get(p.x + ',' + p.y);
    if (here !== undefined && here <= 700) p.think = Math.min(p.think, 0);
    else if (here === undefined && p.dir) {
      const [dx, dy] = D[p.dir], t = lethal.get((p.x + dx) + ',' + (p.y + dy));
      if (t !== undefined && t <= botStep(p) + 200) { p.dir = null; p.path = null; p.think = Math.min(p.think, 0); }
    }
    if (p.think <= 0) { p.think = 180 + Math.random() * 120; botThink(room, i, p); }
  });
  for (const p of pl) {
    if (!p || !p.alive) continue;
    p.cd -= dt;
    if (p.cd <= 0 && p.dir) {
      const [dx, dy] = D[p.dir], nx = p.x + dx, ny = p.y + dy, v = g[ny][nx];
      if ((v === 0 || v === 3) && !bombs.some(b => b.x == nx && b.y == ny)) { p.x = nx; p.y = ny; p.cd = p.bot ? botStep(p) : Math.max(70, 160 - p.sp * 25); }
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
if (require.main === module) setInterval(() => {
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

if (require.main === module) srv.listen(PORT, '0.0.0.0', () => console.log('Bomba Mano 5x5 rodando na porta ' + PORT));
module.exports = { start, update, botThink, lethalTimes, bfs, genMap, placeBomb };
