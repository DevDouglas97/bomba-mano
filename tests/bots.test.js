// Testes de integração dos bots: sobem o servidor de verdade e jogam via WebSocket.
// Rode com: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3217;
let srv;
const wait = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  srv = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT) },
  });
  await wait(600);
});
after(() => srv.kill());

function client() {
  const ws = new WebSocket('ws://127.0.0.1:' + PORT);
  const c = { ws, msgs: [] };
  ws.on('message', m => c.msgs.push(JSON.parse(m)));
  c.open = new Promise(r => ws.on('open', r));
  c.send = o => ws.send(JSON.stringify(o));
  c.last = t => c.msgs.filter(m => m.t === t).pop();
  c.state = () => c.last('s');
  c.waitFor = async (fn, timeout = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const v = fn();
      if (v) return v;
      await wait(100);
    }
    throw new Error('timeout esperando condição; últimas msgs: ' + JSON.stringify(c.msgs.slice(-3)));
  };
  return c;
}
const botsIn = state => (state.n || []).filter(n => n && /^Bot \d+$/.test(n[0]));

test('modo solo: entra direto numa partida 5x5 com 9 bots', async () => {
  const c = client(); await c.open;
  c.send({ t: 'join', name: 'Douglas', solo: true });
  const me = await c.waitFor(() => c.last('me'));
  assert.ok(me.room, 'recebeu código da sala');
  await c.waitFor(() => c.last('map'));
  const s = await c.waitFor(() => c.state() && c.state().phase === 'play' && c.state().a && c.state());
  assert.deepStrictEqual(s.a, [5, 5], 'cinco vivos de cada lado');
  const named = await c.waitFor(() => c.msgs.find(m => m.t === 's' && m.n && m.n.filter(Boolean).length === 10));
  assert.strictEqual(botsIn(named).length, 9, 'nove bots nomeados');
  assert.deepStrictEqual(botsIn(named).map(n => n[0]).sort(),
    ['Bot 1', 'Bot 2', 'Bot 3', 'Bot 4', 'Bot 5', 'Bot 6', 'Bot 7', 'Bot 8', 'Bot 9'],
    'nomes são Bot 1 até Bot 9, sem nomes de pessoas');
  assert.strictEqual(named.n.filter(n => n && n[1] === 0).length, 5, 'time vermelho completo');
  assert.strictEqual(named.n.filter(n => n && n[1] === 1).length, 5, 'time azul completo');
  c.ws.close();
});

test('bots se movem, plantam bombas e não se matam todos de uma vez', async () => {
  const c = client(); await c.open;
  c.send({ t: 'join', name: 'Douglas', solo: true });
  await c.waitFor(() => c.state() && c.state().phase === 'play' && c.state().p && c.state().p.length);
  const start = new Map(c.state().p.map(p => [p[0], p[2] + ',' + p[3]]));
  let sawBomb = false, moved = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {   // observa 10 s de partida de verdade
    await wait(250);
    const s = c.state();
    if (!s) continue;
    if ((s.b && s.b.length) || (s.f && s.f.length)) sawBomb = true;
    moved = s.p.filter(p => start.has(p[0]) && start.get(p[0]) !== p[2] + ',' + p[3]).length;
  }
  assert.ok(moved >= 5, `pelo menos 5 bots saíram do lugar (moveram ${moved})`);
  assert.ok(sawBomb, 'algum bot plantou bomba (ou ela já explodiu)');
  const alive = c.state().a[0] + c.state().a[1];
  assert.ok(alive >= 7, `bots não se matam rápido: ${alive} vivos após 10 s`);
  c.ws.close();
});

test('sala com 2 humanos completa os times com 8 bots ao iniciar', async () => {
  const a = client(), b = client();
  await Promise.all([a.open, b.open]);
  a.send({ t: 'join', name: 'Alice', create: true });
  const code = (await a.waitFor(() => a.last('me'))).room;
  b.send({ t: 'join', name: 'Beto', room: code });
  await b.waitFor(() => b.last('me'));
  a.send({ t: 'start' });
  const s = await a.waitFor(() => a.state() && a.state().phase === 'play' && a.state().a && a.state());
  assert.deepStrictEqual(s.a, [5, 5]);
  const named = await a.waitFor(() => a.msgs.find(m => m.t === 's' && m.n && botsIn(m).length === 8));
  assert.strictEqual(botsIn(named).length, 8);
  a.ws.close(); b.ws.close();
});

test('desligar os bots no lobby mantém a partida só com humanos', async () => {
  const a = client(), b = client();
  await Promise.all([a.open, b.open]);
  a.send({ t: 'join', name: 'Alice', create: true });
  const code = (await a.waitFor(() => a.last('me'))).room;
  b.send({ t: 'join', name: 'Beto', room: code });
  await b.waitFor(() => b.last('me'));
  a.send({ t: 'bots' });   // desliga o preenchimento
  await a.waitFor(() => a.msgs.find(m => m.t === 's' && m.fill === false));
  a.send({ t: 'start' });
  const s = await a.waitFor(() => a.state() && a.state().phase === 'play' && a.state().a && a.state());
  assert.deepStrictEqual(s.a, [1, 1], 'só os dois humanos');
  const named = a.msgs.filter(m => m.t === 's' && m.n).pop();
  assert.strictEqual(botsIn(named).length, 0, 'nenhum bot na partida');
  a.ws.close(); b.ws.close();
});

test('um humano sozinho na sala consegue iniciar com bots', async () => {
  const a = client(); await a.open;
  a.send({ t: 'join', name: 'Alice', create: true });
  await a.waitFor(() => a.last('me'));
  a.send({ t: 'start' });   // sem ninguém no outro time: os bots completam
  const s = await a.waitFor(() => a.state() && a.state().phase === 'play' && a.state().a && a.state());
  assert.deepStrictEqual(s.a, [5, 5]);
  a.ws.close();
});
