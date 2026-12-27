// Testes da IA dos bots (nível mediano): o foco é não se matar sozinho.
// Rode com: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const { start, update, botThink, lethalTimes } = require('../server.js');

const MW = 45, MH = 27;
function makeRoom({ bot = {}, enemy = null, bombs = [], flames = [], items = {}, cells = {}, floor = true } = {}) {
  const g = [...Array(MH)].map(() => Array(MW).fill(1));
  if (floor) for (let y = 1; y < MH - 1; y++) for (let x = 1; x < MW - 1; x++) g[y][x] = 0;
  for (const [k, v] of Object.entries(cells)) { const [x, y] = k.split(',').map(Number); g[y][x] = v; }
  const pl = Array(10).fill(null);
  pl[0] = { x: 10, y: 10, team: 0, alive: true, nb: 1, r: 2, sp: 0, cd: 0, placed: 0, dir: null, bot: true, think: 0, bombCd: 0, path: null, dest: null, ...bot };
  if (enemy) pl[5] = { x: 30, y: 10, team: 1, alive: true, nb: 1, r: 2, sp: 0, cd: 0, placed: 0, dir: null, ...enemy };
  return { code: 'TEST', slots: Array(10).fill(null), phase: 'play', msg: '', namesDirty: true, fillBots: false, bots: {},
    G: { g, items, bombs, flames, pl, ec: [], ei: [] } };
}
const run = (room, ms) => { for (let t = 0; t < ms; t += 40) update(room, 40); };

test('perigo tem relógio: cadeia antecipa a explosão e bomba de aliado não mata', () => {
  const room = makeRoom({
    bot: { x: 24, y: 10 },
    bombs: [
      { x: 20, y: 10, t: 300, r: 2, o: 5, tm: 1 },    // inimiga: atinge a minha
      { x: 22, y: 10, t: 2400, r: 3, o: 0, tm: 0 },   // minha: explode em cadeia aos 300 ms
      { x: 24, y: 13, t: 2000, r: 3, o: 1, tm: 0 },   // aliado: fogo amigo desligado, não é perigo
    ],
  });
  const lethal = lethalTimes(room, 0, room.G.pl[0]);
  assert.strictEqual(lethal.get('24,10'), 300, 'minha bomba explode em cadeia, não no pavio dela');
});

test('não planta bomba sem rota de fuga', () => {
  const cells = {};
  for (let x = 8; x <= 12; x++) cells[x + ',10'] = 0;   // corredor fechado, sem canto seguro
  const room = makeRoom({ floor: false, cells, enemy: { x: 12, y: 10 } });
  for (let k = 0; k < 20; k++) botThink(room, 0, room.G.pl[0]);
  assert.strictEqual(room.G.bombs.length, 0, 'sem fuga, sem bomba');
});

test('planta com fuga, foge para casa segura e sobrevive à própria bomba', () => {
  const room = makeRoom({ enemy: { x: 12, y: 10 } });
  for (let k = 0; k < 30 && !room.G.bombs.length; k++) botThink(room, 0, room.G.pl[0]);
  assert.strictEqual(room.G.bombs.length, 1, 'plantou para atacar o inimigo alinhado');
  const lethal = lethalTimes(room, 0, room.G.pl[0]);
  assert.ok(room.G.pl[0].dest && !lethal.has(room.G.pl[0].dest.join(',')), 'destino da fuga é casa segura');
  run(room, 3200);
  assert.ok(room.G.pl[0].alive, 'sobreviveu à própria explosão');
});

test('não volta para a linha de fogo nem entra na chama ainda acesa', () => {
  const room = makeRoom({
    bot: { x: 10, y: 11 },
    enemy: { x: 30, y: 10 },
    bombs: [{ x: 10, y: 10, t: 100, r: 2, o: 0, tm: 0 }],
  });
  room.G.pl[0].placed = 1;
  run(room, 1600);
  assert.ok(room.G.pl[0].alive, 'esperou a chama apagar em vez de pisar nela');
});

test('destino não é casa letal, mesmo com a explosão longe', () => {
  const room = makeRoom({
    enemy: { x: 30, y: 10 },
    items: { '12,10': 'R' },
    bombs: [{ x: 12, y: 12, t: 2400, r: 2, o: 5, tm: 1 }],
  });
  for (let k = 0; k < 20; k++) {
    botThink(room, 0, room.G.pl[0]);
    assert.notDeepStrictEqual(room.G.pl[0].dest, [12, 10], 'não para em cima do item dentro da linha de fogo');
  }
});

test('inimigo escondido no mato não vira alvo', () => {
  const room = makeRoom({ enemy: { x: 12, y: 10 }, cells: { '12,10': 3 } });
  for (let k = 0; k < 20; k++) botThink(room, 0, room.G.pl[0]);
  assert.strictEqual(room.G.bombs.length, 0, 'não planta em quem não está vendo');
});

test('simulação 5x5 só de bots: suicídio é exceção, não o padrão', () => {
  let suicides = 0, alive30 = 0;
  const MATCHES = 5;
  for (let m = 0; m < MATCHES; m++) {
    const room = { code: 'SIM', slots: Array(10).fill(null), G: null, phase: 'lobby', msg: '', namesDirty: true, fillBots: true, bots: {} };
    start(room);
    let t = 0, counted30 = false;
    while (room.phase === 'play' && t < 40000) {
      const before = room.G.pl.map(p => p && p.alive);
      update(room, 40); t += 40;
      room.G.pl.forEach((p, i) => {
        if (before[i] && p && !p.alive && room.G.flames.some(f => f.x === p.x && f.y === p.y && f.o === i)) suicides++;
      });
      if (!counted30 && t >= 30000) { counted30 = true; alive30 += room.G.pl.filter(p => p && p.alive).length; }
    }
    if (!counted30) alive30 += room.G.pl.filter(p => p && p.alive).length;
  }
  assert.ok(suicides / MATCHES <= 1.5, `suicídios por partida: ${suicides / MATCHES} (antes da correção eram ~6)`);
  assert.ok(alive30 / MATCHES >= 7.5, `vivos aos 30 s: ${alive30 / MATCHES} de 10 (antes eram ~4,6)`);
});
