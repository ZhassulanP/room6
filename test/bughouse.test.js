import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createRoom, joinRoom, newPlayer, tick, view } from '../src/game.js';

const names = ['Host', 'Partner', 'First opponent', 'Second opponent'];
const tokens = ['host', 'partner', 'first', 'second'];

function sit(room, token, seat, now = 1000) {
  act(room, token, 'bughouse-seat', { seat }, now);
}

function seatPlayers(room, seats = ['0w', '1b', '0b', '1w']) {
  seats.forEach((seat, index) => sit(room, tokens[index], seat));
}

function setup(count = 4, start = true) {
  const room = createRoom('123456', newPlayer(names[0], tokens[0]), { game: 'bughouse', capacity: 20 }, 1000);
  for (let i = 1; i < count; i++) joinRoom(room, newPlayer(names[i], tokens[i]), 1000);
  if (start) {
    seatPlayers(room);
    act(room, 'host', 'start', {}, 1000);
  }
  return room;
}

function submit(room, token, action, data = {}, now = 2000) {
  const { id, seat, boards } = view(room, token).round;
  act(room, token, 'bughouse-' + action, { roundId: id, revision: boards[seat.board].revision, position: boards[0].revision + boards[1].revision, ...data }, now);
}

function move(room, token, from, to, promotion) {
  submit(room, token, 'move', { from, to, promotion });
}

test('chess rooms seat exactly four and cannot enter or leave through game switching', () => {
  const room = setup(3, false);
  const host = room.players[0];
  assert.deepEqual(room.settings, { game: 'bughouse', capacity: 4, timeControl: { minutes: 10, increment: 0 } });
  assert.throws(() => act(room, 'host', 'start'), /все четыре места/);
  assert.throws(() => act(room, 'host', 'switch-game', { game: 'spy' }), /Неизвестное действие/);
  assert.throws(() => act(room, 'host', 'settings', { game: 'wordmine' }), /Неизвестное действие/);
  for (const game of ['wordmine', 'spy']) {
    const other = createRoom('654321', host, { game }, 1000);
    assert.throws(() => act(other, 'host', 'switch-game', { game: 'bughouse' }), /Неизвестная игра/);
    assert.throws(() => act(other, 'host', 'settings', { game: 'bughouse' }), /Неизвестная игра/);
  }
  joinRoom(room, newPlayer(names[3], tokens[3]), 1000);
  assert.throws(() => joinRoom(room, newPlayer('Fifth', 'fifth'), 1000), /уже четыре/);
  assert.equal(view(room, 'host').canStart, false);
  assert.throws(() => act(room, 'host', 'start'), /все четыре места/);
  seatPlayers(room, ['0w', '0b', '1w', '1b']);
  assert.equal(view(room, 'host').canStart, true);
  assert.throws(() => act(room, 'second', 'start'), /ведущему/);
  act(room, 'host', 'start', {}, 1000);
  const started = view(room, 'second');
  assert.deepEqual(started.round.seat, { board: 1, color: 'b', team: 1 });
  assert.deepEqual(view(room, 'host').round.seat, { board: 0, color: 'w', team: 1 });
  assert.equal(tick(room, 600_999), false);
  assert.equal(room.phase, 'chess');
  assert.deepEqual(started.round.boards.map(board => board.clock), Array(2).fill({ remainingMs: { w: 600_000, b: 600_000 }, deadline: 601_000 }));
  assert.ok(started.players.every(player => !Object.hasOwn(player, 'token')));
});

test('players choose and release their own seats, and departures free seats', () => {
  const room = setup(4, false);
  const [host, partner, first] = room.players;
  // A lobby from an earlier release has no explicitly claimed seats.
  room.settings.partnerId = partner.id;
  room.settings.colorsSwapped = true;
  assert.ok(view(room, 'host').seats.every(({ w, b }) => w.id === null && b.id === null));
  assert.throws(() => sit(room, 'partner', '2w'), { status: 400 });
  sit(room, 'host', '1w');
  sit(room, 'partner', '0w');
  act(room, 'partner', 'ready');
  assert.throws(() => sit(room, 'partner', '1w'), { status: 409 });
  assert.equal(view(room, 'host').seats[0].w.id, partner.id);
  assert.equal(view(room, 'host').seats[1].w.id, host.id);
  sit(room, 'partner', '1b');
  const moved = view(room, 'host');
  assert.equal(moved.seats[0].w.id, null);
  assert.equal(moved.seats[1].b.id, partner.id);
  assert.equal(moved.players.find(player => player.id === partner.id).ready, false);

  sit(room, 'first', '0w');
  sit(room, 'second', '0b');
  assert.equal(view(room, 'host').canStart, true);
  sit(room, 'partner', null);
  assert.equal(view(room, 'host').canStart, false);
  sit(room, 'partner', '1b');
  joinRoom(room, newPlayer('FIRST OPPONENT', 'first-reconnected'), 2000);
  assert.equal(view(room, 'host').seats[0].w.id, first.id);
  act(room, 'first-reconnected', 'leave', {}, 2100);
  joinRoom(room, newPlayer('First opponent', 'first-returned'), 2200);
  assert.equal(view(room, 'host').seats[0].w.id, null);
  assert.equal(view(room, 'host').canStart, false);
  sit(room, 'first-returned', '0w', 2300);
  act(room, 'host', 'kick', { playerId: first.id }, 2400);
  assert.equal(view(room, 'host').seats[0].w.id, null);
});

test('chosen seats determine match colors and teams and carry back to the lobby', () => {
  const room = setup(4, false);
  seatPlayers(room, ['0b', '0w', '1b', '1w']);
  const original = view(room, 'host').seats;
  act(room, 'host', 'start', {}, 1000);
  assert.deepEqual(view(room, 'host').round.seat, { board: 0, color: 'b', team: 2 });
  assert.deepEqual(view(room, 'second').round.seat, { board: 1, color: 'w', team: 2 });
  assert.throws(() => sit(room, 'host', null), { status: 409 });
  assert.throws(() => move(room, 'host', 'e7', 'e5'), /ход соперника/);
  move(room, 'partner', 'e2', 'e4');
  move(room, 'host', 'd7', 'd5');
  move(room, 'partner', 'e4', 'd5');
  assert.deepEqual(view(room, 'first').round.boards[1].reserve.b, { p: 1 });

  act(room, 'host', 'lobby');
  assert.deepEqual(view(room, 'host').seats, original);
});

test('a legal capture adds exactly one piece to the opposite board and a legal drop spends the turn', () => {
  const room = setup();
  assert.throws(() => move(room, 'first', 'e7', 'e5'), /ход соперника/);
  assert.throws(() => move(room, 'host', 'e2', 'e5'), /Недопустимый ход/);
  move(room, 'host', 'e2', 'e4');
  move(room, 'first', 'd7', 'd5');
  move(room, 'host', 'e4', 'd5');
  move(room, 'second', 'g1', 'f3');
  const { round } = view(room, 'partner');
  assert.deepEqual(round.boards[1].reserve, { w: {}, b: { p: 1 } });
  assert.ok(round.drops.p.includes('e6'));
  assert.ok(!round.drops.p.includes('g1'));
  assert.throws(() => submit(room, 'partner', 'drop', { piece: 'p', to: 'g1' }), /нельзя поставить/);
  assert.throws(() => submit(room, 'partner', 'drop', { piece: 'q', to: 'e6' }), /нельзя поставить/);
  submit(room, 'partner', 'drop', { piece: 'p', to: 'e6' });
  const board = view(room, 'partner').round.boards[1];
  assert.equal(board.pieces.e6, 'bp');
  assert.equal(board.turn, 'w');
  assert.deepEqual(board.reserve.b, {});
  assert.equal(room.round.boards[0].revision, 3);
  assert.throws(() => submit(room, 'partner', 'drop', { piece: 'p', to: 'e5', revision: 1 }), /ход уже сменился/);
});

test('en passant and captured promotions transfer pawns', () => {
  const room = setup();
  move(room, 'host', 'e2', 'e4');
  move(room, 'first', 'a7', 'a6');
  move(room, 'host', 'e4', 'e5');
  move(room, 'first', 'd7', 'd5');
  move(room, 'host', 'e5', 'd6');
  const afterCapture = view(room, 'host').round;
  assert.equal(afterCapture.boards[0].pieces.d5, undefined);
  assert.equal(afterCapture.boards[0].pieces.d6, 'wp');
  assert.deepEqual(afterCapture.boards[1].reserve.b, { p: 1 });

  room.round.boards[0].fen = '1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  assert.deepEqual(view(room, 'host').round.moves.filter(move => move.from === 'a7' && move.to === 'a8').map(move => move.promotion).sort(), ['b', 'n', 'q', 'r']);
  move(room, 'host', 'a7', 'a8', 'n');
  assert.equal(view(room, 'host').round.boards[0].pieces.a8, 'wn');
  move(room, 'first', 'b8', 'a8');
  assert.deepEqual(room.round.boards[1].reserve.w, { p: 1 });
});

test('a reserve drop can block a check that otherwise ends the whole match', () => {
  for (const hasReserve of [false, true]) {
    const room = setup();
    const board = room.round.boards[0];
    board.fen = 'k7/6r1/8/8/3r1r2/8/8/4K3 b - - 0 1';
    if (hasReserve) board.reserve.w.p = 1;
    move(room, 'first', 'g7', 'e7');
    if (!hasReserve) {
      assert.equal(room.phase, 'finished');
      assert.deepEqual(room.round.result, { reason: 'checkmate', winnerTeam: 2, board: 0 });
      assert.throws(() => move(room, 'second', 'e2', 'e4'), /завершилась/);
      continue;
    }
    assert.equal(room.phase, 'chess');
    assert.deepEqual(view(room, 'host').round.drops.p, ['e6', 'e5', 'e4', 'e3', 'e2']);
    assert.throws(() => submit(room, 'host', 'drop', { piece: 'p', to: 'h4' }), /нельзя поставить/);
    submit(room, 'host', 'drop', { piece: 'p', to: 'e2' });
    assert.equal(view(room, 'host').round.boards[0].check, false);
  }
});

test('stalemate is a draw only when the player also has no legal drops', () => {
  for (const hasReserve of [false, true]) {
    const room = setup();
    const board = room.round.boards[0];
    board.fen = '7k/5K2/8/6Q1/8/8/8/8 w - - 0 1';
    if (hasReserve) board.reserve.b.n = 1;
    move(room, 'host', 'g5', 'g6');
    const { round } = view(room, 'first');
    assert.equal(round.boards[0].check, false);
    assert.deepEqual(round.moves, []);
    if (hasReserve) {
      assert.ok(round.drops.n.includes('a8'));
      assert.equal(room.phase, 'chess');
    } else {
      assert.equal(room.phase, 'finished');
      assert.deepEqual(round.result, { reason: 'stalemate', winnerTeam: null, board: 0 });
    }
  }
});

test('rejoining restores the seat, and leaving forfeits the match for the departing team', () => {
  const room = setup();
  move(room, 'host', 'e2', 'e4');
  const started = view(room, 'host').round;
  joinRoom(room, newPlayer('HOST', 'host-returned'), 2000);
  assert.throws(() => view(room, 'host'), /Войдите снова/);
  assert.deepEqual(view(room, 'host-returned').round, started);
  const departingId = view(room, 'partner').me;
  act(room, 'partner', 'leave', {}, 3000);
  assert.equal(room.phase, 'finished');
  assert.deepEqual(room.round.result, { reason: 'resignation', winnerTeam: 2, board: 1 });
  assert.deepEqual(room.round.boards.map(board => board.clock), [
    { remainingMs: { w: 599_000, b: 599_000 }, deadline: null },
    { remainingMs: { w: 598_000, b: 600_000 }, deadline: null }
  ]);
  const back = joinRoom(room, newPlayer('Partner', 'partner-returned'));
  assert.equal(back.id, departingId);
  act(room, 'host-returned', 'lobby');
  act(room, 'host-returned', 'start');
  assert.notEqual(room.round.id, started.id);
  assert.throws(() => submit(room, 'host-returned', 'move', { roundId: started.id, from: 'e2', to: 'e4' }), /партия уже/);
});

test('all four players must agree to a draw in the current position', () => {
  const room = setup();
  submit(room, 'host', 'draw');
  move(room, 'host', 'e2', 'e4');
  assert.deepEqual(room.round.drawVotes, []);
  assert.throws(() => submit(room, 'host', 'draw', { position: 0 }), /ход уже сменился/);
  for (const token of tokens.slice(0, 3)) submit(room, token, 'draw');
  assert.equal(room.phase, 'chess');
  submit(room, 'second', 'draw');
  assert.equal(room.phase, 'finished');
  assert.deepEqual(room.round.result, { reason: 'agreement', winnerTeam: null, board: null });
});

test('a host rematch resets both boards and clocks while keeping seats or swapping colors', () => {
  const room = setup(4, false);
  const timeControl = { minutes: 3, increment: 2 };
  seatPlayers(room, ['0w', '0b', '1w', '1b']);
  act(room, 'host', 'start', { timeControl }, 1000);
  const original = structuredClone(room.round);
  assert.equal(view(room, 'host').canRematch, false);
  assert.throws(() => submit(room, 'host', 'rematch'), { status: 409, message: /завершите партию/ });

  move(room, 'host', 'e2', 'e4');
  move(room, 'partner', 'd7', 'd5');
  move(room, 'host', 'e4', 'd5');
  submit(room, 'partner', 'draw');
  submit(room, 'first', 'resign');
  assert.equal(view(room, 'host').canRematch, true);
  assert.equal(view(room, 'partner').canRematch, false);
  assert.throws(() => submit(room, 'partner', 'rematch'), { status: 403 });

  submit(room, 'host', 'rematch', {}, 3000);
  assert.equal(room.phase, 'chess');
  assert.notEqual(room.round.id, original.id);
  assert.deepEqual(room.round.seats, original.seats);
  assert.deepEqual(room.settings.timeControl, timeControl);
  assert.deepEqual(room.round.boards, original.boards.map(board => ({
    ...board, clock: { ...board.clock, deadline: 183_000 }
  })));
  assert.deepEqual(room.round.drawVotes, []);
  assert.equal(room.round.result, null);
  assert.throws(() => submit(room, 'host', 'move', { roundId: original.id, from: 'e2', to: 'e4' }), { status: 409 });

  submit(room, 'host', 'resign', {}, 4000);
  assert.throws(() => submit(room, 'host', 'rematch', { roundId: original.id }, 5000), { status: 409 });
  submit(room, 'host', 'rematch', { swapColors: true }, 5000);
  const swapped = original.seats.map(({ w, b }) => ({ w: b, b: w }));
  assert.deepEqual(room.round.seats, swapped);
  assert.deepEqual(view(room, 'host').round.seat, { board: 0, color: 'b', team: 1 });
  act(room, 'host', 'lobby', {}, 6000);
  assert.deepEqual(view(room, 'host').seats, swapped);
});

test('a rematch waits for the original lineup and preserves seats after a player rejoins', () => {
  const room = setup();
  const { id, seats } = room.round;
  act(room, 'partner', 'leave', {}, 2000);
  assert.equal(view(room, 'host').canRematch, false);
  assert.throws(() => act(room, 'host', 'bughouse-rematch', { roundId: id }, 2100), { status: 409, message: /те же четыре/ });

  joinRoom(room, newPlayer('Replacement', 'replacement'), 2200);
  assert.equal(view(room, 'host').canRematch, false);
  assert.throws(() => act(room, 'host', 'bughouse-rematch', { roundId: id }, 2300), { status: 409 });
  act(room, 'replacement', 'leave', {}, 2400);
  joinRoom(room, newPlayer('Partner', 'partner-returned'), 2500);
  assert.equal(view(room, 'host').canRematch, true);
  submit(room, 'host', 'rematch', {}, 2600);
  assert.deepEqual(room.round.seats, seats);
  assert.deepEqual(view(room, 'partner-returned').round.seat, { board: 1, color: 'b', team: 1 });
});

test('only the host can set a valid time control before starting a match', () => {
  const room = setup(4, false);
  seatPlayers(room);
  const timeControl = { minutes: 5, increment: 3 };
  assert.throws(() => act(room, 'partner', 'bughouse-clock', { timeControl }, 1000), /ведущему/);
  assert.throws(() => act(room, 'host', 'bughouse-clock', { timeControl: { minutes: 0 } }, 1000), /Минуты на игрока/);
  assert.throws(() => act(room, 'host', 'start', { timeControl: { increment: -1 } }, 1000), /Добавление секунд/);
  assert.equal(room.phase, 'lobby');
  act(room, 'host', 'bughouse-clock', { timeControl }, 1000);
  assert.deepEqual(view(room, 'partner').settings.timeControl, timeControl);
  act(room, 'host', 'start', { timeControl: { minutes: '2', increment: '0' } }, 2000);
  assert.deepEqual(view(room, 'partner').settings.timeControl, { minutes: 2, increment: 0 });
  assert.equal(room.round.boards[1].clock.deadline, 122_000);
  assert.throws(() => act(room, 'host', 'bughouse-clock', { timeControl }, 2000), /доступны в лобби/);
});

test('legal moves and drops charge the active clock and add its increment only on that board', () => {
  const room = setup(4, false);
  seatPlayers(room);
  act(room, 'host', 'start', { timeControl: { minutes: 1, increment: 2 } }, 1000);
  const [board, other] = room.round.boards;
  submit(room, 'host', 'move', { from: 'e2', to: 'e4' }, 5500);
  assert.deepEqual(board.clock, { remainingMs: { w: 57_500, b: 60_000 }, deadline: 65_500 });
  assert.throws(() => submit(room, 'first', 'move', { from: 'e7', to: 'e4' }, 6000), /Недопустимый ход/);
  assert.equal(board.clock.deadline, 65_500);
  board.reserve.b.n = 1;
  submit(room, 'first', 'drop', { piece: 'n', to: 'f6' }, 8500);
  assert.deepEqual(board.clock, { remainingMs: { w: 57_500, b: 59_000 }, deadline: 66_000 });
  assert.deepEqual(other.clock, { remainingMs: { w: 60_000, b: 60_000 }, deadline: 61_000 });
});

test('the earliest flag ends both boards and a late move cannot change the result', () => {
  const room = setup();
  submit(room, 'host', 'move', { from: 'e2', to: 'e4' }, 51_000);
  submit(room, 'first', 'move', { from: 'e7', to: 'e5' }, 660_000);
  const { round, phase } = view(room, 'host', 660_000);
  assert.equal(phase, 'finished');
  assert.deepEqual(round.result, { reason: 'timeout', winnerTeam: 1, board: 1 });
  assert.equal(round.boards[0].pieces.e7, 'bp');
  assert.deepEqual(round.boards.map(board => board.clock), [
    { remainingMs: { w: 550_000, b: 50_000 }, deadline: null },
    { remainingMs: { w: 0, b: 600_000 }, deadline: null }
  ]);
  assert.equal(tick(room, 700_000), false);
});

test('simultaneous flags by opposing teams draw the match', () => {
  const room = setup();
  assert.equal(tick(room, 601_000), true);
  assert.deepEqual(room.round.result, { reason: 'timeout', winnerTeam: null, board: null });
  assert.deepEqual(room.round.boards.map(board => board.clock.remainingMs.w), [0, 0]);
});

test('legacy active matches keep their original timing and get clocks on the next match', () => {
  const room = setup();
  delete room.settings.timeControl;
  room.round.boards.forEach(board => { delete board.clock; });
  assert.equal(tick(room, 7_000_000), false);
  assert.equal(view(room, 'host').round.boards[0].clock, null);
  assert.deepEqual(view(room, 'host').settings.timeControl, { minutes: 10, increment: 0 });
  move(room, 'host', 'e2', 'e4');
  submit(room, 'host', 'resign', {}, 7_000_000);
  submit(room, 'host', 'rematch', {}, 7_000_000);
  assert.equal(view(room, 'host').round.boards[0].clock.deadline, 7_600_000);
});
