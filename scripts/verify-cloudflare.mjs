import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
let gameTime = Date.now();
mock.method(Date, 'now', () => gameTime);

// Exercise the actual deployment artifact against SQLite with the D1 interface.
const source = await readFile(new URL('../dist/server/index.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;
const db = new DatabaseSync(':memory:');
db.exec(await readFile(new URL('../drizzle/0000_rooms.sql', import.meta.url), 'utf8'));
const DB = {
  prepare(sql) {
    return {
      bind(...values) {
        return {
          async first() { return db.prepare(sql).get(...values); },
          async run() { return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } }; }
        };
      }
    };
  }
};
async function request(path, body, token, status = 200) {
  const response = await worker.fetch(new Request('https://word-mine.test' + path, {
    method: body ? 'POST' : 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body && { body: JSON.stringify(body) })
  }), { DB });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
try {
  const page = await worker.fetch(new Request('https://word-mine.test/'), { DB });
  const html = await page.text();
  assert.match(html, /<title>Room6<\/title>/);
  assert.match(html, /data-language="kk"[^>]*>ҚҚ<\/button>/);
  const host = await request('/api/rooms', { name: 'Host', settings: { useDefaultWords: false, customWords: 'Самолёт' } }, null, 201);
  assert.match(host.room.code, /^[0-9]{6}$/);
  const base = '/api/rooms/' + host.room.code;
  const clients = [
    { ...host, name: 'Host' },
    { ...await request(base + '/join', { name: 'Guest One' }), name: 'Guest One' },
    { ...await request(base + '/join', { name: 'Guest Two' }), name: 'Guest Two' }
  ];
  const started = await request(base + '/action', { action: 'start' }, host.token);
  const { explainerId, guesserId } = started.room.round;
  const guesser = clients.find(client => client.room.me === guesserId);
  const miner = clients.find(client => ![explainerId, guesserId].includes(client.room.me));
  assert.equal(started.room.round.deadline - started.room.serverNow, 60000);
  await request(base + '/action', { action: 'mine', data: { word: 'два  слова' } }, miner.token);
  const placed = await request(base, null, miner.token);
  assert.equal(placed.room.phase, 'mining');
  const replaced = await request(base + '/action', { action: 'mine', data: { word: 'новая мина' } }, miner.token);
  assert.equal(replaced.room.round.myMine, 'новая мина');
  assert.equal(replaced.room.round.deadline, started.room.round.deadline);
  gameTime = started.room.round.deadline;
  const hidden = await request(base, null, guesser.token);
  assert.equal(hidden.room.round.word, null); assert.equal(hidden.room.round.mines, null);
  assert.equal(hidden.room.round.deadline, null);
  const result = await request(base + '/action', { action: 'guess', data: { word: 'СаМоЛеТ' } }, guesser.token);
  assert.equal(result.room.phase, 'result'); assert.equal(result.room.players.find(p => p.id === guesserId).score, 1);
  const recovered = await request(base + '/join', { name: guesser.name.toUpperCase() });
  assert.equal(recovered.rejoined, true); assert.equal(recovered.room.me, guesser.room.me);
  assert.equal(recovered.room.players.length, 3); assert.equal(recovered.room.players.find(p => p.id === guesserId).score, 1);
  await request(base, null, guesser.token, 401);
  for (const client of clients) await request(base + '/action', { action: 'leave' }, client === guesser ? recovered.token : client.token);
  const returned = await request(base + '/join', { name: 'HOST' });
  assert.equal(returned.room.me, host.room.me); assert.equal(returned.room.hostId, host.room.me);
  assert.equal(returned.room.players[0].score, Number([explainerId, guesserId].includes(host.room.me)));
  console.log('Cloudflare artifact verified: password-free rooms, D1 queries, roles, mines, answers, scores and nickname recovery.');

  const chessModule = await worker.fetch(new Request('https://word-mine.test/bughouse.js'), { DB });
  assert.equal(chessModule.status, 200);
  assert.match(await chessModule.text(), /export function renderBughouse/);
  const pieceArt = await worker.fetch(new Request('https://word-mine.test/chess-pieces.svg'), { DB });
  assert.equal(pieceArt.status, 200);
  assert.equal(pieceArt.headers.get('content-type'), 'image/svg+xml');
  assert.equal([...((await pieceArt.text()).matchAll(/<symbol id="[wb][pnbrqk]"/g))].length, 12);
  const chessHost = await request('/api/rooms', { name: 'Chess host', settings: { game: 'bughouse' } }, null, 201);
  assert.match(chessHost.room.code, /^[0-9]{6}$/);
  assert.deepEqual(chessHost.room.settings.timeControl, { minutes: 10, increment: 0 });
  const chessBase = '/api/rooms/' + chessHost.room.code;
  const partner = await request(chessBase + '/join', { name: 'Chess partner' });
  const first = await request(chessBase + '/join', { name: 'First opponent' });
  const second = await request(chessBase + '/join', { name: 'Second opponent' });
  const sit = (client, seat) => request(chessBase + '/action', { action: 'bughouse-seat', data: { seat } }, client.token);
  await request(chessBase + '/action', { action: 'start' }, chessHost.token, 400);
  const contenders = [partner, first];
  const claims = await Promise.allSettled(contenders.map(client => sit(client, '0w')));
  assert.equal(claims.filter(claim => claim.status === 'fulfilled').length, 1);
  const loser = claims.find(claim => claim.status === 'rejected');
  assert.equal(loser.reason.actual, 409);
  assert.match(loser.reason.message, /место уже занято/);
  const winner = contenders[claims.findIndex(claim => claim.status === 'fulfilled')];
  assert.equal((await request(chessBase, null, chessHost.token)).room.seats[0].w.id, winner.room.me);
  await sit(winner, null);
  await Promise.all([sit(chessHost, '0w'), sit(partner, '1b'), sit(first, '0b'), sit(second, '1w')]);
  const timeControl = { minutes: 1, increment: 2 };
  await request(chessBase + '/action', { action: 'bughouse-clock', data: { timeControl } }, chessHost.token);
  const match = await request(chessBase + '/action', { action: 'start' }, chessHost.token);
  assert.deepEqual(match.room.settings.timeControl, timeControl);
  assert.deepEqual(match.room.round.boards.map(board => board.clock.deadline), [gameTime + 60_000, gameTime + 60_000]);
  const play = (client, action, data) => request(chessBase + '/action', { action: 'bughouse-' + action, data: { ...data, roundId: match.room.round.id } }, client.token);
  gameTime += 2000;
  await Promise.all([chessHost, second].map(client => play(client, 'move', { from: 'e2', to: 'e4', revision: 0 })));
  gameTime += 3000;
  await Promise.all([first, partner].map(client => play(client, 'move', { from: 'd7', to: 'd5', revision: 1 })));
  gameTime += 4000;
  await Promise.all([chessHost, second].map(client => play(client, 'move', { from: 'e4', to: 'd5', revision: 2 })));
  const captures = await request(chessBase, null, partner.token);
  assert.deepEqual(captures.room.round.boards.map(board => board.reserve.b), [{ p: 1 }, { p: 1 }]);
  gameTime += 3000;
  await play(partner, 'drop', { piece: 'p', to: 'e6', revision: 3 });
  const chessState = await request(chessBase, null, chessHost.token);
  assert.equal(chessState.room.round.boards[1].pieces.e6, 'bp');
  assert.deepEqual(chessState.room.round.boards[1].reserve.b, {});
  assert.deepEqual(chessState.room.round.boards[1].clock.remainingMs, { w: 58_000, b: 58_000 });
  gameTime = chessState.room.round.boards[0].clock.deadline;
  const flagged = await play(first, 'move', { from: 'e7', to: 'e5', revision: 3 });
  assert.equal(flagged.room.phase, 'finished');
  assert.deepEqual(flagged.room.round.result, { reason: 'timeout', winnerTeam: 1, board: 0 });
  gameTime += 3000;
  const finished = await request(chessBase, null, partner.token);
  assert.deepEqual(finished.room.round.result, flagged.room.round.result);
  assert.deepEqual(finished.room.round.boards[1].clock, { remainingMs: { w: 2000, b: 58_000 }, deadline: null });
  console.log('Cloudflare artifact verified: Bughouse seating, concurrent captures, piece drops and time controls.');
} finally { db.close(); mock.restoreAll(); }
