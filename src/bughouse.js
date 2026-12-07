import { Chess, DEFAULT_POSITION } from 'chess.js';

const reserveTypes = ['p', 'n', 'b', 'r', 'q'];
const promotions = ['n', 'b', 'r', 'q'];
const opposite = color => color === 'w' ? 'b' : 'w';
const isSquare = value => typeof value === 'string' && /^[a-h][1-8]$/.test(value);
const boardTurn = board => board.fen.split(' ', 2)[1];
const activeTimeLeft = (clock, color, now) => Math.max(0, Math.min(clock.remainingMs[color], clock.deadline - now));

export function swapBughouseColors(seats) {
  return seats.map(({ w, b }) => ({ w: b, b: w }));
}

const emptySeats = [
  { w: { id: null, team: 1 }, b: { id: null, team: 2 } },
  { w: { id: null, team: 2 }, b: { id: null, team: 1 } }
];

export function bughouseSeats(room, seats = room.bughouseLobbySeats ?? emptySeats) {
  const present = new Set(room.players.map(player => player.id));
  const lobbySeat = ({ id, team }) => ({ id: present.has(id) ? id : null, team });
  return seats.map(({ w, b }) => ({ w: lobbySeat(w), b: lobbySeat(b) }));
}

export function startBughouse(room, now, seats) {
  const initialMs = room.settings.timeControl.minutes * 60_000;
  room.phase = 'chess';
  room.round = {
    id: crypto.randomUUID(),
    names: Object.fromEntries(room.players.map(({ id, name }) => [id, name])),
    seats,
    boards: Array.from({ length: 2 }, () => ({
      fen: DEFAULT_POSITION, promoted: [], reserve: { w: {}, b: {} }, revision: 0, last: null,
      clock: { remainingMs: { w: initialMs, b: initialMs }, deadline: now + initialMs }
    })),
    drawVotes: [],
    result: null
  };
}

function seatOf(seats, playerId) {
  const board = seats.findIndex(({ w, b }) => w.id === playerId || b.id === playerId);
  if (board < 0) return null;
  const color = seats[board].w.id === playerId ? 'w' : 'b';
  return { board, color, team: seats[board][color].team };
}

export function hasBughouseLineup(room, seats) {
  return room.players.length === 4 && room.players.every(player => seatOf(seats, player.id));
}

function legalDrops(chess, reserve) {
  const types = reserveTypes.filter(type => reserve[type] > 0);
  if (!types.length) return {};

  const color = chess.turn();
  const blocking = chess.isCheck() ? new Chess(chess.fen()) : null;
  const squares = [];
  for (const [row, rank] of chess.board().entries()) {
    for (const [column, piece] of rank.entries()) {
      if (piece) continue;
      const square = `${'abcdefgh'[column]}${8 - row}`;
      if (blocking) {
        // Every drop occupies the same square, so one piece can test king safety for all types.
        blocking.put({ type: 'n', color }, square);
        const safe = !blocking.isCheck();
        blocking.remove(square);
        if (!safe) continue;
      }
      squares.push(square);
    }
  }
  return Object.fromEntries(types.map(type => [type, type === 'p' ? squares.filter(square => !/[18]$/.test(square)) : squares]));
}

function finishBughouse(room, reason, now, winnerTeam = null, boardIndex = null) {
  for (const board of room.round.boards) {
    const { clock } = board;
    if (clock?.deadline == null) continue;
    const color = boardTurn(board);
    clock.remainingMs[color] = activeTimeLeft(clock, color, now);
    clock.deadline = null;
  }
  room.round.result = { reason, winnerTeam, board: boardIndex };
  room.phase = 'finished';
}

export function tickBughouse(room, now) {
  if (room.phase !== 'chess') return false;
  const { boards, seats } = room.round;
  const deadlines = boards.map(board => board.clock?.deadline ?? Infinity);
  const firstDeadline = Math.min(...deadlines);
  if (now < firstDeadline) return false;

  const expired = deadlines.flatMap((deadline, index) => deadline === firstDeadline ? [index] : []);
  const [losingTeam, otherTeam] = new Set(expired.map(index => seats[index][boardTurn(boards[index])].team));
  const winner = otherTeam === undefined ? 3 - losingTeam : null;
  finishBughouse(room, 'timeout', firstDeadline, winner, expired.length === 1 ? expired[0] : null);
  return true;
}

export function resignBughouse(room, playerId, now) {
  const seat = seatOf(room.round.seats, playerId);
  if (seat) finishBughouse(room, 'resignation', now, 3 - seat.team, seat.board);
}

export function playBughouse(room, playerId, action, data, now, requireThat) {
  const match = room.round;
  requireThat(match && data?.roundId === match.id, 'Эта партия уже завершилась или сменилась.', 409);
  // An action that encounters an expired clock returns the finished match to the client.
  if (match.result?.reason === 'timeout') return;
  requireThat(room.phase === 'chess', 'Эта партия уже завершилась или сменилась.', 409);
  const seat = seatOf(match.seats, playerId);
  requireThat(seat, 'В этой партии вы наблюдатель.', 403);
  const { board: index, color, team } = seat;
  if (action === 'bughouse-resign') {
    resignBughouse(room, playerId, now);
    return;
  }
  if (action === 'bughouse-draw') {
    requireThat(data.position === match.boards[0].revision + match.boards[1].revision, 'Этот ход уже сменился. Дождитесь обновления экрана.', 409);
    match.drawVotes = match.drawVotes.includes(playerId)
      ? match.drawVotes.filter(id => id !== playerId)
      : [...match.drawVotes, playerId];
    if (match.drawVotes.length === 4) finishBughouse(room, 'agreement', now);
    return;
  }

  const board = match.boards[index];
  requireThat(data.revision === board.revision, 'Этот ход уже сменился. Дождитесь обновления экрана.', 409);
  const chess = new Chess(board.fen);
  requireThat(chess.turn() === color, 'Сейчас ход соперника.', 403);
  requireThat(isSquare(data.to), 'Недопустимый ход.');

  if (action === 'bughouse-drop') {
    const { piece, to } = data;
    requireThat(reserveTypes.includes(piece) && legalDrops(chess, board.reserve[color])[piece]?.includes(to), 'Сюда нельзя поставить эту фигуру.');
    chess.put({ type: piece, color }, to);
    const [position, , castling, , halfMoves, moveNumber] = chess.fen().split(' ');
    chess.load([position, opposite(color), castling, '-', piece === 'p' ? 0 : Number(halfMoves) + 1, Number(moveNumber) + Number(color === 'b')].join(' '));
    if (--board.reserve[color][piece] === 0) delete board.reserve[color][piece];
    board.last = { to };
  } else {
    const { from, to, promotion } = data;
    requireThat(isSquare(from) && (promotion === undefined || promotions.includes(promotion)), 'Недопустимый ход.');
    let move;
    try { move = chess.move({ from, to, promotion }); } catch { requireThat(false, 'Недопустимый ход.'); }
    if (move.captured) {
      const captured = board.promoted.includes(to) ? 'p' : move.captured;
      const partnerReserve = match.boards[1 - index].reserve[opposite(color)];
      partnerReserve[captured] = (partnerReserve[captured] ?? 0) + 1;
    }
    const promoted = move.promotion || board.promoted.includes(from);
    board.promoted = board.promoted.filter(square => square !== from && square !== to);
    if (promoted) board.promoted.push(to);
    board.last = { from, to };
  }

  board.fen = chess.fen();
  board.revision++;
  const { clock } = board;
  if (clock) {
    clock.remainingMs[color] = activeTimeLeft(clock, color, now) + room.settings.timeControl.increment * 1000;
    clock.deadline = now + clock.remainingMs[chess.turn()];
  }
  match.drawVotes = [];
  if (!chess.moves().length && !Object.values(legalDrops(chess, board.reserve[chess.turn()])).some(squares => squares.length)) {
    if (chess.isCheck()) finishBughouse(room, 'checkmate', now, team, index);
    else finishBughouse(room, 'stalemate', now, null, index);
  }
}

export function bughouseView(room, playerId) {
  const match = room.round;
  const seat = seatOf(match.seats, playerId);
  let moves = [], drops = {};
  const boards = match.boards.map((board, index) => {
    const chess = new Chess(board.fen);
    const turn = chess.turn();
    const pieces = Object.fromEntries(chess.board().flat().filter(Boolean).map(({ square, color, type }) => [square, color + type]));
    if (room.phase === 'chess' && seat?.board === index && seat.color === turn) {
      moves = chess.moves({ verbose: true }).map(({ from, to, promotion }) => ({ from, to, promotion }));
      drops = legalDrops(chess, board.reserve[turn]);
    }
    return { pieces, turn, check: chess.isCheck(), reserve: board.reserve, revision: board.revision, last: board.last, clock: board.clock ?? null };
  });
  return { id: match.id, seats: match.seats, names: match.names, boards, seat, moves, drops, drawVotes: match.drawVotes, result: match.result };
}
