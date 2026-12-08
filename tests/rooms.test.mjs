import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  Lobby, COUNTDOWN_MS, FINISH_GRACE_MS, ROOM_SIZE, ROAM_CODE, ROAM_CIRCUIT,
} from '../server/rooms.mjs';
import { CARS } from '../js/data/cars.js';
import { CIRCUITS } from '../js/data/circuits.js';

function harness() {
  let clock = 1_000_000;
  const timers = [];
  const lobby = new Lobby({
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { fn, at: clock + ms, done: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => { if (t) t.done = true; },
  });
  const advance = (ms) => {
    clock += ms;
    for (const t of [...timers]) {
      if (!t.done && t.at <= clock) {
        t.done = true;
        t.fn();
      }
    }
  };
  let n = 0;
  const connect = (name = `p${n}`) => {
    n += 1;
    const conn = {
      id: `c${n}`,
      userId: `u_${name}`,
      username: name,
      inbox: [],
      closed: null,
      send(m) { this.inbox.push(m); },
      close(code, reason) { this.closed = { code, reason }; },
      last(type) { return [...this.inbox].reverse().find((m) => m.type === type); },
      all(type) { return this.inbox.filter((m) => m.type === type); },
    };
    lobby.connect(conn);
    return conn;
  };
  const send = (conn, msg) => lobby.handle(conn, msg);
  return { lobby, connect, send, advance };
}

function raceReady(h, count = 2) {
  const conns = Array.from({ length: count }, (_, i) => h.connect(`d${i}`));
  h.send(conns[0], { type: 'create', public: false, circuitId: 'neon-city' });
  // These races are humans only; bot races have their own tests below.
  h.send(conns[0], { type: 'config', bots: false });
  const code = conns[0].last('room').room.code;
  for (const c of conns.slice(1)) {
    h.send(c, { type: 'join', code });
    h.send(c, { type: 'ready', ready: true });
  }
  return { conns, code };
}

test('welcome, private room creation and joining by code', () => {
  const h = harness();
  const a = h.connect('alice');
  assert.equal(a.last('welcome').name, 'alice');
  h.send(a, { type: 'create', public: false, circuitId: 'neon-city' });
  const room = a.last('room').room;
  assert.match(room.code, /^[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(room.circuitId, 'neon-city');
  assert.equal(room.hostId, a.id);

  const b = h.connect('bob');
  h.send(b, { type: 'join', code: room.code.toLowerCase() });
  assert.equal(b.last('room').room.players.length, 2);
  assert.equal(a.last('room').room.players.length, 2);

  const c = h.connect('carol');
  h.send(c, { type: 'join', code: 'ZZZZZ' });
  assert.equal(c.last('error').message, 'No room with that code.');
});

test('quick match fills open public rooms and never private ones', () => {
  const h = harness();
  const host = h.connect('host');
  h.send(host, { type: 'create', public: false });
  const a = h.connect('a');
  h.send(a, { type: 'quick' });
  const pub = a.last('room').room;
  assert.equal(pub.public, true);
  assert.notEqual(pub.code, host.last('room').room.code);
  const b = h.connect('b');
  h.send(b, { type: 'quick' });
  assert.equal(b.last('room').room.code, pub.code);
});

test('rooms are capped at ROOM_SIZE players', () => {
  const h = harness();
  const host = h.connect('host');
  h.send(host, { type: 'create' });
  const { code } = host.last('room').room;
  for (let i = 1; i < ROOM_SIZE; i++) h.send(h.connect(), { type: 'join', code });
  const late = h.connect('late');
  h.send(late, { type: 'join', code });
  assert.equal(late.last('error').message, 'That room is full.');
});

test('only the host configures and starts; everyone must be ready', () => {
  const h = harness();
  const a = h.connect('a');
  const b = h.connect('b');
  h.send(a, { type: 'create' });
  const { code } = a.last('room').room;
  h.send(b, { type: 'join', code });

  h.send(b, { type: 'config', circuitId: 'dockyard' });
  assert.equal(b.last('error').message, 'Only the host can change the race.');
  h.send(a, { type: 'config', circuitId: 'nope' });
  assert.equal(a.last('error').message, 'Unknown circuit.');
  h.send(a, { type: 'config', circuitId: 'dockyard', laps: 2 });
  assert.equal(b.last('room').room.circuitId, 'dockyard');
  assert.equal(b.last('room').room.laps, 2);

  h.send(a, { type: 'start' });
  assert.equal(a.last('error').message, 'Every driver must be ready.');
  h.send(b, { type: 'ready', ready: true });
  assert.equal(a.last('room').room.canStart, true);
  // Changing the race resets readiness.
  h.send(a, { type: 'config', laps: 3 });
  assert.equal(a.last('room').room.canStart, false);
});

test('a full race: countdown, relayed positions, finish order by server clock', () => {
  const h = harness();
  const { conns: [a, b, c] } = raceReady(h, 3);
  h.send(a, { type: 'start' });
  const start = b.last('start');
  assert.equal(start.startIn, COUNTDOWN_MS);
  assert.deepEqual(start.players.map((p) => p.grid).sort(), [0, 1, 2]);
  assert.equal(a.last('room').room.state, 'countdown');

  h.advance(COUNTDOWN_MS);
  assert.equal(a.last('room').room.state, 'racing');

  h.send(a, { type: 'state', x: 1, z: 2, h: 0.5, s: 30, d: 100, c: 1, f: 3 });
  assert.deepEqual(b.last('state'), { type: 'state', id: a.id, x: 1, z: 2, h: 0.5, s: 30, d: 100, c: 1, f: 3 });
  assert.equal(a.last('state'), undefined, 'own state is not echoed');
  h.send(a, { type: 'state', x: 'evil', z: 2, h: 0, s: 0, d: 0, c: 0 });
  assert.equal(b.all('state').length, 1, 'malformed state is dropped');

  // Too fast to be real: rejected.
  h.advance(1000);
  h.send(c, { type: 'finish', bestLap: 1 });
  assert.equal(c.last('error').message, 'Finish rejected.');

  h.advance(120_000);
  h.send(c, { type: 'finish', bestLap: 40 });
  assert.equal(a.last('grace').ms, FINISH_GRACE_MS);
  h.advance(5_000);
  h.send(a, { type: 'finish', bestLap: 39 });
  // b never finishes: the grace timer ends the race.
  h.advance(FINISH_GRACE_MS);
  const { results } = b.last('results');
  assert.deepEqual(results.map((r) => r.id), [c.id, a.id, b.id]);
  assert.deepEqual(results.map((r) => r.finished), [true, true, false]);
  assert.equal(results[0].timeMs, 121_000);
  assert.equal(b.last('room').room.state, 'lobby', 'room returns to the lobby for a rematch');
});

test('online races record a replay and hand its id to every driver', () => {
  const h = harness();
  const saved = [];
  h.lobby.onRaceRecording = (room, replay) => saved.push(replay);
  const { conns: [a, b] } = raceReady(h, 2);
  h.send(a, { type: 'start' });
  const start = b.last('start');
  assert.match(start.raceId, /^[0-9a-f]{16}$/);

  h.advance(COUNTDOWN_MS);
  for (let i = 0; i < 45; i++) {
    h.send(a, { type: 'state', x: i, z: i * 2, h: 0.25, s: 20, d: i, c: 1, f: 0 });
    h.send(b, { type: 'state', x: -i, z: i, h: 1.25, s: 18, d: i, c: 1, f: 0 });
    h.advance(1000 / 15);
  }
  // A malformed pose must not become a replay frame.
  h.send(a, { type: 'state', x: 'evil', z: 0, h: 0, s: 0, d: 0, c: 0 });
  h.advance(40_000);
  h.send(a, { type: 'finish', bestLap: 13 });
  h.send(b, { type: 'finish', bestLap: 14 });

  const results = b.last('results');
  assert.equal(results.replayId, start.raceId);
  assert.equal(saved.length, 1);
  const replay = saved[0];
  assert.equal(replay.id, start.raceId);
  assert.equal(replay.rate, 15);
  assert.ok(replay.frames > 30, 'a short race still produces a watchable replay');
  assert.equal(replay.duration, (replay.frames - 1) / 15);
  assert.deepEqual(replay.players.map((p) => p.id), start.players.map((p) => p.id));
  assert.equal(replay.tracks.length, start.players.length);
  for (const track of replay.tracks) {
    assert.ok(track.length >= replay.frames * 3 - 3);
    assert.ok(track.every(Number.isFinite));
  }
  assert.deepEqual(replay.results.map((r) => r.id), results.results.map((r) => r.id));
  assert.equal(replay.latest, undefined, 'live lookup tables are not persisted');
});

test('shared city roam is never recorded as a race replay', () => {
  const h = harness();
  let saved = 0;
  h.lobby.onRaceRecording = () => { saved += 1; };
  const a = h.connect('alice');
  const b = h.connect('bob');
  h.send(a, { type: 'roam' });
  h.send(b, { type: 'roam' });
  h.advance(1000);
  for (let i = 0; i < 10; i++) {
    h.send(a, { type: 'state', x: i, z: 0, h: 0, s: 10, d: 0, c: 0, f: 0 });
    h.advance(100);
  }
  assert.equal(saved, 0);
  assert.equal(h.lobby.rooms.get(ROAM_CODE).replay, undefined);
});

test('the race ends as soon as every remaining driver finished or forfeited', () => {
  const h = harness();
  const { conns: [a, b] } = raceReady(h, 2);
  h.send(a, { type: 'start' });
  h.advance(COUNTDOWN_MS + 200_000);
  h.send(b, { type: 'forfeit' });
  assert.equal(a.last('left').id, b.id);
  h.send(a, { type: 'finish', bestLap: 50 });
  assert.deepEqual(a.last('results').results.map((r) => [r.id, r.finished]), [[a.id, true], [b.id, false]]);
});

test('host leaving hands the room over; the last player closes it', () => {
  const h = harness();
  const { conns: [a, b] } = raceReady(h, 2);
  const { code } = a.last('room').room;
  h.lobby.disconnect(a);
  assert.equal(b.last('room').room.hostId, b.id);
  h.send(b, { type: 'leave' });
  assert.equal(b.last('room').room, null);
  assert.equal(h.lobby.rooms.has(code), false);
});

test('a disconnect mid-race does not stall the others', () => {
  const h = harness();
  const { conns: [a, b] } = raceReady(h, 2);
  h.send(a, { type: 'start' });
  h.advance(COUNTDOWN_MS + 200_000);
  h.lobby.disconnect(b);
  assert.equal(a.last('left').id, b.id);
  h.send(a, { type: 'finish', bestLap: 50 });
  assert.equal(a.last('results').results.length, 1);
});

test('cars are validated and locked once racing', () => {
  const h = harness();
  const { conns: [a] } = raceReady(h, 2);
  const car = CARS.find((c) => !c.starter);
  h.send(a, { type: 'car', carId: car.id, look: { paint: 'javascript:alert(1)', plate: '<b>' } });
  const me = a.last('room').room.players.find((p) => p.id === a.id);
  assert.equal(me.carId, car.id);
  assert.match(me.look.paint, /^#[0-9a-f]{6}$/i);
  assert.equal(me.look.plate, 'B');
  h.send(a, { type: 'car', carId: 'not-a-car' });
  assert.equal(a.last('error').message, 'Unknown car.');
  h.send(a, { type: 'start' });
  h.send(a, { type: 'car', carId: CARS[0].id });
  assert.equal(a.last('error').message, 'Cars are locked once a race starts.');
});

test('a second connection for the same account replaces the first', () => {
  const h = harness();
  const first = h.connect('same');
  h.send(first, { type: 'create' });
  const second = h.connect('same');
  assert.equal(first.closed.code, 4000);
  assert.equal(h.lobby.players.has(first.id), false);
  assert.equal(h.lobby.rooms.size, 0, 'the abandoned room was closed');
  assert.ok(h.lobby.players.has(second.id));
});

test('position relay is rate limited per player', () => {
  const h = harness();
  const { conns: [a, b] } = raceReady(h, 2);
  h.send(a, { type: 'start' });
  h.advance(COUNTDOWN_MS);
  for (let i = 0; i < 100; i++) h.send(a, { type: 'state', x: 0, z: 0, h: 0, s: 0, d: 0, c: 0 });
  assert.equal(b.all('state').length, 40);
});

test('every circuit is a valid online venue', () => {
  const h = harness();
  const a = h.connect();
  for (const circuit of CIRCUITS.filter((c) => !c.practiceOnly)) {
    h.send(a, { type: 'create', circuitId: circuit.id });
    assert.equal(a.last('room').room.circuitId, circuit.id);
  }
  assert.equal(h.lobby.rooms.size, 1, 'creating again leaves the previous room');
});

test('practice-only venues are not online venues', () => {
  const h = harness();
  const a = h.connect();
  // Creating with the runway falls back to the first real circuit...
  h.send(a, { type: 'create', circuitId: 'runway-01' });
  const room = a.last('room').room;
  assert.notEqual(room.circuitId, 'runway-01');
  // ...and the host cannot configure the room onto it later.
  h.send(a, { type: 'config', circuitId: 'runway-01' });
  assert.equal(a.last('error').message, 'Unknown circuit.');
  assert.equal(h.lobby.rooms.get(room.code).circuitId, room.circuitId);
});

test('city roam is one persistent room joinable without a race', () => {
  const h = harness();
  const a = h.connect('alice');
  h.send(a, { type: 'roam' });
  const room = a.last('room').room;
  assert.equal(room.code, ROAM_CODE);
  assert.equal(room.mode, 'roam');
  assert.equal(room.state, 'roaming');
  assert.equal(room.circuitId, ROAM_CIRCUIT);
  assert.equal(room.players.length, 1);

  // Joining by the fixed code works too, and nobody has to ready up or start.
  const b = h.connect('bob');
  h.send(b, { type: 'join', code: ROAM_CODE });
  assert.equal(b.last('room').room.players.length, 2);
  assert.ok(a.all('room').some((m) => m.room.players.length === 2));
  assert.equal(b.all('start').length, 0);
  h.send(a, { type: 'start' });
  assert.equal(b.all('start').length, 0);
  h.send(a, { type: 'config', laps: 5 });
  assert.equal(a.last('error').message, 'Only the host can change the race.');
});

test('roam relays positions and gives late joiners the last poses', () => {
  const h = harness();
  const a = h.connect('alice');
  h.send(a, { type: 'roam' });
  h.send(a, { type: 'state', x: 12, z: 34, h: 1.5, s: 9, d: 0, c: 0, f: 2 });

  const b = h.connect('bob');
  h.send(b, { type: 'roam' });
  const snapshot = b.last('room').room;
  assert.equal(snapshot.states[a.id].x, 12);
  assert.equal(snapshot.states[a.id].z, 34);
  assert.equal(snapshot.states[a.id].f, 2);

  // Live relays keep flowing while roaming, and a later joiner sees the newest pose.
  h.send(a, { type: 'state', x: 20, z: 10, h: 0, s: 12, d: 0, c: 0, f: 0 });
  const live = b.last('state');
  assert.equal(live.id, a.id);
  assert.equal(live.x, 20);
  const c = h.connect('carol');
  h.send(c, { type: 'roam' });
  assert.equal(c.last('room').room.states[a.id].x, 20);
});

test('the shared city survives an empty room and keeps its code', () => {
  const h = harness();
  const a = h.connect('alice');
  h.send(a, { type: 'roam' });
  h.send(a, { type: 'leave' });
  assert.equal(a.last('room').room, null);
  assert.ok(h.lobby.rooms.has(ROAM_CODE), 'roam room is not torn down');
  assert.equal(h.lobby.rooms.get(ROAM_CODE).members.length, 0);
  assert.deepEqual(h.lobby.rooms.get(ROAM_CODE).states, {});

  const b = h.connect('bob');
  h.send(b, { type: 'roam' });
  assert.equal(b.last('room').room.code, ROAM_CODE);
});

test('leaving roam notifies others without race results or ranked hooks', () => {
  const h = harness();
  let results = 0;
  h.lobby.onRaceResults = () => { results += 1; };
  const a = h.connect('alice');
  const b = h.connect('bob');
  h.send(a, { type: 'roam' });
  h.send(b, { type: 'roam' });
  h.send(a, { type: 'leave' });
  assert.ok(b.all('left').some((m) => m.id === a.id));
  assert.equal(b.all('results').length, 0);
  assert.equal(b.all('start').length, 0);
  assert.equal(results, 0);
  const room = b.last('room').room;
  assert.equal(room.players.length, 1);
  assert.equal(room.states[a.id], undefined);
});

test('the city room is not advertised as a public race', () => {
  const h = harness();
  const a = h.connect('alice');
  h.send(a, { type: 'roam' });
  h.send(a, { type: 'list' });
  assert.equal(a.last('rooms').rooms.length, 0);
});

test('public room list shows open public lobbies only', async () => {
  const { Lobby } = await import('../server/rooms.mjs');
  const lobby = new Lobby({ setTimer: () => 0, clearTimer: () => {} });
  const conn = (id) => ({ id, userId: `u${id}`, username: `P${id}`, sent: [], send(m) { this.sent.push(m); }, close() {} });
  const a = conn('a'); const b = conn('b'); const c = conn('c');
  [a, b, c].forEach((x) => lobby.connect(x));
  lobby.handle(a, { type: 'create', public: true });
  lobby.handle(b, { type: 'create', public: false });
  lobby.handle(c, { type: 'list' });
  const list = c.sent.filter((m) => m.type === 'rooms').pop().rooms;
  assert.equal(list.length, 1);
  assert.equal(list[0].players, 1);
  assert.ok(list[0].host);
});

/* ───────────── guests, bots, late joins and presence ───────────── */

function soloBotRace(h) {
  const host = h.connect('host');
  h.send(host, { type: 'create', public: true, circuitId: 'neon-city' });
  h.send(host, { type: 'start' });
  const start = host.last('start');
  h.advance(COUNTDOWN_MS);
  return { host, start, code: host.last('room').room.code };
}

test('one driver can start straight away with bots filling the grid', () => {
  const h = harness();
  const { host, start } = soloBotRace(h);
  assert.equal(start.players.length, 1);
  assert.equal(start.bots.length, ROOM_SIZE - 1);
  assert.deepEqual([...start.players, ...start.bots].map((p) => p.grid).sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal(start.botDriverId, host.id);
  assert.equal(host.last('room').room.state, 'racing');
});

test('humans-only rooms still need two drivers', () => {
  const h = harness();
  const a = h.connect('a');
  h.send(a, { type: 'create' });
  h.send(a, { type: 'config', bots: false });
  assert.equal(a.last('room').room.canStart, false);
  h.send(a, { type: 'start' });
  assert.equal(a.last('error').message, 'Waiting for at least one more driver.');
});

test('only the bot driver can move bots, and the moves are relayed', () => {
  const h = harness();
  const { host, start, code } = soloBotRace(h);
  const late = h.connect('late');
  h.send(late, { type: 'join', code });
  const bot = start.bots.find((b) => !late.last('start').replaced || b.id !== late.last('start').replaced.id);
  h.advance(100);
  h.send(late, { type: 'bots', s: [[bot.id, 1, 2, 0, 10, 5, 1, 0]] });
  assert.equal(host.all('state').length, 0); // late is not the bot driver
  h.send(host, { type: 'bots', s: [[bot.id, 1, 2, 0, 10, 5, 1, 0], ['nope', 1, 1, 0, 0, 0, 0, 0], [bot.id, NaN]] });
  const relayed = late.all('state').filter((m) => m.id === bot.id);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].c, 1);
});

test('a late joiner takes over the last-placed bot mid-race', () => {
  const h = harness();
  const { host, start, code } = soloBotRace(h);
  // Every bot reports a position; the one furthest back has covered least.
  const rows = start.bots.map((b, i) => [b.id, i, i, 0, 20, 100 + i * 50, 1, 0]);
  h.send(host, { type: 'bots', s: rows });
  const last = start.bots[0];
  const late = h.connect('late');
  h.advance(2000);
  h.send(late, { type: 'join', code });
  const joined = late.last('start');
  assert.equal(joined.late, true);
  assert.equal(joined.replaced.id, last.id);
  assert.equal(joined.pose.d, 100);
  assert.equal(joined.elapsedMs, 2000);
  assert.equal(joined.bots.length, ROOM_SIZE - 2);
  assert.ok(joined.states[host.id] === undefined); // host has not sent a state yet
  const takeover = host.last('takeover');
  assert.equal(takeover.botId, last.id);
  assert.equal(takeover.player.name, 'late');
  // The newcomer races in the bot's grid slot.
  assert.equal(host.last('room').room.players.find((p) => p.name === 'late').grid, last.grid);
});

test('quick match drops into a public race under way when no lobby is open', () => {
  const h = harness();
  const { code } = soloBotRace(h);
  const c = h.connect('c');
  h.send(c, { type: 'quick' });
  assert.equal(c.last('start').late, true);
  assert.equal(c.last('room').room.code, code);
});

test('bots pass to another driver when the bot driver finishes or leaves', () => {
  const h = harness();
  const { host, code } = soloBotRace(h);
  const late = h.connect('late');
  h.send(late, { type: 'join', code });
  h.send(host, { type: 'forfeit' });
  assert.equal(late.last('botdriver').id, late.id);
  assert.equal(h.lobby.rooms.get(code).botDriverId, late.id);
});

test('results rank bots by finish time and distance, and bots are never rated', () => {
  const h = harness();
  let rated = null;
  h.lobby.onRaceResults = (room, finishers) => { rated = finishers.map((m) => m.name); };
  const { host, start } = soloBotRace(h);
  const [b0, b1] = start.bots;
  h.send(host, { type: 'bots', s: [[b1.id, 0, 0, 0, 10, 300, 2, 0]] });
  h.advance(120_000);
  h.send(host, { type: 'botfinish', id: b0.id });
  h.advance(1000);
  h.send(host, { type: 'finish', bestLap: null });
  const results = host.last('results');
  assert.equal(results.results[0].id, b0.id);
  assert.equal(results.results[0].bot, true);
  assert.equal(results.results[1].id, host.id);
  assert.equal(results.results[2].id, b1.id); // furthest of the unfinished bots
  assert.equal(results.total, ROOM_SIZE);
  assert.equal(rated, null); // a single human is never rated
});

test('guests never replace each other and are never rated', () => {
  const h = harness();
  let rated = null;
  h.lobby.onRaceResults = (room, finishers) => { rated = finishers.map((m) => m.name); };
  const mk = (name, guest) => {
    const conn = {
      id: `g_${name}`, userId: guest ? `guest_${name}` : `u_${name}`, username: name, guest, inbox: [],
      send(m) { this.inbox.push(m); }, close() { this.closed = true; },
      last(type) { return [...this.inbox].reverse().find((m) => m.type === type); },
    };
    h.lobby.connect(conn);
    return conn;
  };
  const g1 = mk('Guest 1111', true);
  const g2 = mk('Guest 2222', true);
  const acc = mk('alice', false);
  assert.equal(g1.closed, undefined);
  assert.equal(g1.last('welcome').guest, true);
  h.send(acc, { type: 'create', circuitId: 'neon-city' });
  h.send(acc, { type: 'config', bots: false });
  const { code } = acc.last('room').room;
  for (const g of [g1, g2]) {
    h.send(g, { type: 'join', code });
    h.send(g, { type: 'ready', ready: true });
  }
  assert.equal(acc.last('room').room.players.find((p) => p.name === 'Guest 1111').guest, true);
  h.send(acc, { type: 'start' });
  h.advance(COUNTDOWN_MS + 120_000);
  for (const c of [acc, g1, g2]) h.send(c, { type: 'finish', bestLap: null });
  assert.equal(rated, null); // only one account finished
});

test('the live list shows public races, joinable seats and everyone online', () => {
  const h = harness();
  const { code } = soloBotRace(h);
  const watcher = h.connect('watcher');
  h.send(watcher, { type: 'list' });
  const msg = watcher.last('rooms');
  assert.equal(msg.rooms.length, 0); // no lobby waiting
  assert.equal(msg.live.length, 1);
  assert.equal(msg.live[0].code, code);
  assert.equal(msg.live[0].joinable, true);
  assert.equal(msg.live[0].bots, ROOM_SIZE - 1);
  assert.equal(msg.presence.total, 2);
  const host = msg.presence.players.find((p) => p.name === 'host');
  assert.equal(host.status, 'racing');
  assert.equal(host.code, code);
  assert.equal(msg.presence.players.find((p) => p.name === 'watcher').status, 'menu');
});

test('private room codes are not revealed in the presence list', () => {
  const h = harness();
  const a = h.connect('a');
  h.send(a, { type: 'create', public: false });
  h.send(a, { type: 'list' });
  assert.equal(a.last('rooms').presence.players[0].code, null);
  assert.equal(a.last('rooms').live.length, 0);
});
