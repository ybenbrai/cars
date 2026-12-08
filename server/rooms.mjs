// Online race lobby: rooms, matchmaking and race flow.
//
// Transport-agnostic so it can be unit tested: every connection is an object
// with `{ id, userId, username, send(message), close(code, reason) }`.
//
// The server is the authority on who is in a room, when a race starts and the
// finishing order (ranked by when the server received each finish). Car
// positions are relayed between clients but not simulated here: this is a
// casual arcade racer and the bundled server stays dependency-free.

import { randomBytes } from 'node:crypto';

import { CARS, normalizeLook } from '../js/data/cars.js';
import { CIRCUITS } from '../js/data/circuits.js';
import { plausibleLap } from '../js/lapCheck.js';
import { REPLAY_RATE, MAX_REPLAY_SECONDS } from '../js/replayData.js';

export const ROOM_SIZE = 6;
export const MAX_ROOMS = 500;
export const COUNTDOWN_MS = 4000;
export const FINISH_GRACE_MS = 45_000;
export const RACE_TIMEOUT_MS = 15 * 60_000;
export const STATE_RATE = 40; // max position updates per second per player
export const MAX_AVG_SPEED = 110; // m/s, sanity bound for finish times
const REPLAY_STEP = 1000 / REPLAY_RATE;
const MAX_REPLAY_FRAMES = MAX_REPLAY_SECONDS * REPLAY_RATE;
const MIN_REPLAY_FRAMES = 30; // don't persist a replay shorter than ~2 seconds
// One shared city, joined through the CITY ROAM button rather than a race code.
// It stays alive while empty so friends can drop in and out at any time.
export const ROAM_CODE = 'CITY';
export const ROAM_CIRCUIT = 'downtown-run';
const LAP_CHOICES = [2, 3, 4, 5];
// Online lobbies only host real circuits: practice-only venues such as the
// test runway never appear as a race venue.
const ONLINE_CIRCUITS = CIRCUITS.filter((c) => !c.practiceOnly);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
// Bots fill the empty seats of an online race so one driver can start at
// once; anyone who arrives later takes a bot's seat mid-race. The driving
// itself runs on one player's machine (the bot driver) and is relayed.
export const BOT_STATE_RATE = 20; // bot batches per second from the driver
const BOT_NAMES = [
  'Rook', 'Vega', 'Kasumi', 'Brannigan', 'Ortega', 'Lindqvist', 'Mazur', 'Okafor',
  'Tanaka', 'Duval', 'Reyes', 'Novak', 'Haddad', 'Sorensen', 'Ivanova', 'Moreau',
];
// How many drivers (accounts and guests) the live panel lists at most.
const PRESENCE_LIMIT = 40;

const finite = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;

function makeCode(taken) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = randomBytes(5);
    let code = '';
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (!taken.has(code)) return code;
  }
  throw new Error('Could not allocate a room code.');
}

export class Lobby {
  /**
   * @param {{ now?: () => number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [options]
   */
  constructor({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.rooms = new Map(); // code -> room
    this.players = new Map(); // conn.id -> player
  }

  /* ───────────────────────── connections ───────────────────────── */

  connect(conn) {
    // One live connection per account: a second tab replaces the first.
    for (const other of this.players.values()) {
      if (!conn.guest && other.conn.userId === conn.userId) {
        this.disconnect(other.conn);
        other.conn.close(4000, 'Signed in from another tab.');
      }
    }
    const def = CARS.find((c) => c.starter) || CARS[0];
    const player = {
      conn,
      id: conn.id,
      name: conn.username,
      carId: def.id,
      look: normalizeLook(def, {}),
      room: null,
      ready: false,
      grid: 0,
      finished: false,
      finishMs: null,
      bestLap: null,
      forfeit: false,
      rate: { start: 0, count: 0 },
    };
    this.players.set(conn.id, player);
    conn.send({
      type: 'welcome', id: conn.id, name: player.name, guest: !!conn.guest, roomSize: ROOM_SIZE,
    });
    return player;
  }

  disconnect(conn) {
    const player = this.players.get(conn.id);
    if (!player) return;
    this.leaveRoom(player);
    this.players.delete(conn.id);
  }

  /** Handle one parsed client message. Unknown or malformed input is ignored. */
  handle(conn, message) {
    const player = this.players.get(conn.id);
    if (!player || !message || typeof message !== 'object') return;
    switch (message.type) {
      case 'car': return this.setCar(player, message);
      case 'quick': return this.quickMatch(player);
      case 'create': return this.createRoom(player, { isPublic: !!message.public, circuitId: message.circuitId });
      case 'join': return this.joinByCode(player, message.code);
      case 'roam': return this.joinRoam(player);
      case 'leave': return this.leaveRoom(player, true);
      case 'config': return this.configure(player, message);
      case 'ready': return this.setReady(player, !!message.ready);
      case 'start': return this.startRace(player);
      case 'state': return this.relayState(player, message);
      case 'bots': return this.relayBots(player, message);
      case 'botfinish': return this.botFinish(player, message);
      case 'finish': return this.finish(player, message);
      case 'forfeit': return this.forfeit(player);
      case 'list': return conn.send({
        type: 'rooms', rooms: this.publicRooms(), live: this.liveRaces(), presence: this.presence(),
      });
      case 'ping': return conn.send({ type: 'pong', t: message.t });
      default: return undefined;
    }
  }

  error(player, message) {
    player.conn.send({ type: 'error', message });
  }

  /* ───────────────────────── rooms ───────────────────────── */

  setCar(player, { carId, look }) {
    const def = CARS.find((c) => c.id === carId);
    if (!def) return this.error(player, 'Unknown car.');
    if (player.room && player.room.state !== 'lobby') return this.error(player, 'Cars are locked once a race starts.');
    player.carId = def.id;
    player.look = normalizeLook(def, look && typeof look === 'object' ? look : {});
    if (player.room) this.broadcastRoom(player.room);
  }

  createRoom(player, { isPublic = false, circuitId } = {}) {
    if (this.rooms.size >= MAX_ROOMS) return this.error(player, 'The server is full. Try again soon.');
    this.leaveRoom(player);
    const circuit = ONLINE_CIRCUITS.find((c) => c.id === circuitId) || ONLINE_CIRCUITS[0];
    const room = {
      code: makeCode(this.rooms),
      isPublic,
      hostId: player.id,
      circuitId: circuit.id,
      laps: LAP_CHOICES.includes(circuit.laps) ? circuit.laps : 3,
      state: 'lobby',
      members: [],
      // Empty seats are filled with bots at the start (host can turn it off).
      fillBots: true,
      bots: [],
      botDriverId: null,
      startedAt: 0,
      firstFinishAt: 0,
      timer: null,
      results: null,
    };
    this.rooms.set(room.code, room);
    this.addToRoom(room, player);
    return room;
  }

  joinByCode(player, rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return this.error(player, 'No room with that code.');
    if (player.room === room) return this.broadcastRoom(room);
    // A race under way can still be joined by taking over one of its bots.
    if (room.state === 'racing' && room.mode !== 'roam') return this.takeBotSeat(player, room);
    // The shared city is always open; only race lobbies reject late joiners.
    if (room.state !== 'lobby' && room.mode !== 'roam') return this.error(player, 'That race has already started.');
    if (room.members.length >= ROOM_SIZE) return this.error(player, 'That room is full.');
    this.leaveRoom(player);
    this.addToRoom(room, player);
    return room;
  }

  quickMatch(player) {
    if (player.room?.isPublic && player.room.state === 'lobby') return this.broadcastRoom(player.room);
    // Fill the fullest open public room first so races actually start.
    let best = null;
    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.state !== 'lobby' || room.members.length >= ROOM_SIZE) continue;
      if (room === player.room) continue;
      if (!best || room.members.length > best.members.length) best = room;
    }
    if (!best) {
      // No lobby waiting: jump into a public race under way instead.
      const live = [...this.rooms.values()].find((r) => r.isPublic && this.freeBotSeat(r));
      if (live) return this.takeBotSeat(player, live);
      return this.createRoom(player, { isPublic: true });
    }
    this.leaveRoom(player);
    this.addToRoom(best, player);
    return best;
  }

  /** Lazily create the single shared city. Unlike race rooms it is never torn
   *  down when the last driver leaves, so its code always works. */
  ensureRoamRoom() {
    let room = this.rooms.get(ROAM_CODE);
    if (room) return room;
    room = {
      code: ROAM_CODE,
      mode: 'roam',
      isPublic: false, // reached through the CITY ROAM button, not matchmaking
      hostId: null,
      circuitId: ROAM_CIRCUIT,
      laps: 0,
      state: 'roaming',
      members: [],
      states: {}, // id -> last relayed pose, so late joiners see everyone
      startedAt: 0,
      firstFinishAt: 0,
      timer: null,
      results: null,
    };
    this.rooms.set(room.code, room);
    return room;
  }

  joinRoam(player) {
    const room = this.ensureRoamRoom();
    if (player.room === room) return this.broadcastRoom(room);
    if (room.members.length >= ROOM_SIZE) return this.error(player, 'The city is full. Try again soon.');
    this.leaveRoom(player);
    this.addToRoom(room, player);
    return room;
  }

  addToRoom(room, player) {
    player.room = room;
    player.ready = false;
    this.resetRaceFields(player);
    room.members.push(player);
    this.broadcastRoom(room);
  }

  leaveRoom(player, notify = false) {
    const room = player.room;
    if (!room) {
      if (notify) player.conn.send({ type: 'room', room: null });
      return;
    }
    room.members = room.members.filter((m) => m !== player);
    player.room = null;
    player.ready = false;
    if (notify) player.conn.send({ type: 'room', room: null });
    if (!room.members.length) {
      // The city outlives its visitors; only race rooms are recycled.
      if (room.mode === 'roam') {
        room.states = {};
      } else {
        this.closeRoom(room);
      }
      return;
    }
    if (room.hostId === player.id) room.hostId = room.members[0].id;
    if (room.mode === 'roam') {
      delete room.states[player.id];
      this.broadcast(room, { type: 'left', id: player.id });
    } else if (room.state === 'countdown' || room.state === 'racing') {
      this.broadcast(room, { type: 'left', id: player.id });
      this.assignBotDriver(room);
      this.checkRaceOver(room);
    }
    if (this.rooms.has(room.code)) this.broadcastRoom(room);
  }

  closeRoom(room) {
    this.clearTimer(room.timer);
    room.timer = null;
    room.replay = null;
    this.rooms.delete(room.code);
  }

  configure(player, { circuitId, laps, public: isPublic, bots }) {
    const room = player.room;
    if (!room || room.hostId !== player.id) return this.error(player, 'Only the host can change the race.');
    if (room.state !== 'lobby') return undefined;
    if (circuitId !== undefined) {
      const circuit = ONLINE_CIRCUITS.find((c) => c.id === circuitId);
      if (!circuit) return this.error(player, 'Unknown circuit.');
      room.circuitId = circuit.id;
    }
    if (laps !== undefined) {
      if (!LAP_CHOICES.includes(laps)) return this.error(player, 'Unsupported lap count.');
      room.laps = laps;
    }
    if (isPublic !== undefined) room.isPublic = !!isPublic;
    if (bots !== undefined) room.fillBots = !!bots;
    // A changed race needs everyone to confirm again.
    for (const m of room.members) if (m.id !== room.hostId) m.ready = false;
    this.broadcastRoom(room);
    return undefined;
  }

  setReady(player, ready) {
    const room = player.room;
    if (!room || room.state !== 'lobby') return;
    player.ready = ready;
    this.broadcastRoom(room);
  }

  canStart(room) {
    return room.state === 'lobby'
      && (room.members.length >= 2 || (room.fillBots && room.members.length >= 1))
      && room.members.every((m) => m.id === room.hostId || m.ready);
  }

  startRace(player) {
    const room = player.room;
    if (!room || room.hostId !== player.id) return this.error(player, 'Only the host can start the race.');
    if (room.state !== 'lobby') return undefined;
    if (room.members.length < 2 && !room.fillBots) return this.error(player, 'Waiting for at least one more driver.');
    if (!this.canStart(room)) return this.error(player, 'Every driver must be ready.');

    room.state = 'countdown';
    this.onRaceStart?.(room);
    room.results = null;
    room.firstFinishAt = 0;
    // Random grid so the host has no built-in advantage.
    const order = [...room.members];
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomBytes(1)[0] % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    room.startedAt = this.now() + COUNTDOWN_MS;
    // Bots take the remaining grid slots, after the humans.
    room.bots = room.fillBots ? this.makeBots(room, ROOM_SIZE - order.length, order.length) : [];
    // Record the same fixed-rate tracks the local replay player expects. The
    // grid order is the track order, and the id lets clients fetch it later.
    room.raceId = randomBytes(8).toString('hex');
    room.replay = {
      id: room.raceId,
      code: room.code,
      circuitId: room.circuitId,
      laps: room.laps,
      rate: REPLAY_RATE,
      players: [
        ...order.map((m, index) => ({
          id: m.id, name: m.name, carId: m.carId, look: { ...m.look }, grid: index,
        })),
        ...room.bots.map((b) => ({
          id: b.id, name: b.name, carId: b.carId, look: { ...b.look }, grid: b.grid, bot: true,
        })),
      ],
      tracks: [...order, ...room.bots].map(() => []),
      latest: [...order, ...room.bots].map(() => null),
      byId: {},
      frames: 0,
      nextAt: room.startedAt,
      events: [],
      results: null,
    };
    order.forEach((m, index) => {
      m.grid = index;
      room.replay.byId[m.id] = index;
      this.resetRaceFields(m);
    });
    for (const b of room.bots) room.replay.byId[b.id] = b.grid;
    room.botDriverId = null;
    this.assignBotDriver(room, false);
    this.broadcast(room, {
      type: 'start',
      raceId: room.raceId,
      startIn: COUNTDOWN_MS,
      circuitId: room.circuitId,
      laps: room.laps,
      players: order.map((m) => this.publicPlayer(m, room)),
      bots: room.bots.map((b) => this.publicBot(b)),
      botDriverId: room.botDriverId,
    });
    this.broadcastRoom(room);
    room.timer = this.setTimer(() => {
      room.state = 'racing';
      this.broadcastRoom(room);
      // Hard stop so an abandoned race cannot hold a room forever.
      room.timer = this.setTimer(() => this.endRace(room), RACE_TIMEOUT_MS);
    }, COUNTDOWN_MS);
    return undefined;
  }

  resetRaceFields(player) {
    player.last = null;
    player.finished = false;
    player.finishMs = null;
    player.bestLap = null;
    player.forfeit = false;
  }

  /** Remember a driver's latest pose and fill the fixed-rate replay timeline. */
  recordPose(room, player, pose, now) {
    const rec = room.replay;
    if (!rec) return;
    const index = rec.byId[player.id];
    if (index === undefined) return;
    rec.latest[index] = [round2(pose.x), round2(pose.z), round3(pose.h)];
    if (now >= room.startedAt) this.sampleReplay(room, now);
  }

  /**
   * Append every elapsed 15 Hz frame using the newest pose of each driver.
   * Called from incoming states and at race end so a car that stops sending
   * simply holds its final line instead of freezing the whole recording.
   */
  sampleReplay(room, now) {
    const rec = room.replay;
    if (!rec || rec.frames >= MAX_REPLAY_FRAMES || now < rec.nextAt) return;
    while (rec.frames < MAX_REPLAY_FRAMES && now >= rec.nextAt) {
      rec.tracks.forEach((track, index) => {
        const pose = rec.latest[index];
        if (pose) track.push(pose[0], pose[1], pose[2]);
      });
      rec.frames += 1;
      rec.nextAt += REPLAY_STEP;
    }
  }

  /** Package the recording for storage, dropping the live-only lookup tables. */
  finalizeReplay(room, now) {
    const rec = room.replay;
    if (!rec) return null;
    this.sampleReplay(room, now);
    rec.results = room.results;
    rec.duration = Math.max(0, (rec.frames - 1) / REPLAY_RATE);
    delete rec.latest;
    delete rec.byId;
    delete rec.nextAt;
    room.replay = null;
    return rec.frames >= MIN_REPLAY_FRAMES ? rec : null;
  }

  relayState(player, msg) {
    const room = player.room;
    if (!room || player.finished || player.forfeit) return;
    const roam = room.mode === 'roam';
    // Races relay during their countdown and run; the city relays the whole
    // time it is occupied.
    if (roam ? room.state !== 'roaming' : (room.state !== 'racing' && room.state !== 'countdown')) return;
    const now = this.now();
    const rate = player.rate;
    if (now - rate.start >= 1000) {
      rate.start = now;
      rate.count = 0;
    }
    if (++rate.count > STATE_RATE) return;
    const { x, z, h, s, d, c, f } = msg;
    if (!finite(x, -1e4, 1e4) || !finite(z, -1e4, 1e4) || !finite(h, -1e3, 1e3)
      || !finite(s, -200, 200) || !finite(d, 0, 1e5) || !Number.isInteger(c) || c < 0 || c > 100) return;
    const flags = Number.isInteger(f) ? f & 0xff : 0;
    const out = {
      type: 'state', id: player.id, x, z, h, s, d, c, f: flags,
    };
    player.last = out;
    if (!roam) this.recordPose(room, player, out, now);
    if (roam) room.states[player.id] = out;
    for (const m of room.members) if (m !== player) m.conn.send(out);
  }

  finish(player, { bestLap }) {
    const room = player.room;
    if (!room || room.state !== 'racing' || player.finished || player.forfeit) return;
    // Sanity floor: nothing in the game averages more than ~400 km/h, so a
    // faster finish is a bug or a forged message.
    const circuit = CIRCUITS.find((c) => c.id === room.circuitId);
    const minMs = (((circuit?.length || 500) * room.laps) / MAX_AVG_SPEED) * 1000;
    const now = this.now();
    if (now - room.startedAt < minMs) return this.error(player, 'Finish rejected.');
    // The final forced state has already arrived; hold that line at the flag.
    this.sampleReplay(room, now);
    player.finished = true;
    // Ranked by the server's clock, not the client's claim.
    player.finishMs = Math.max(0, now - room.startedAt);
    // A best lap must be physically possible and fit inside the race time.
    player.bestLap = finite(bestLap, 1, 3600) && plausibleLap(room.circuitId, bestLap)
      && bestLap * room.laps <= (player.finishMs / 1000) * 1.05 + 2 ? bestLap : null;
    room.replay?.events.push({ tMs: player.finishMs, type: 'finished', id: player.id });
    if (!room.firstFinishAt) {
      room.firstFinishAt = now;
      this.clearTimer(room.timer);
      room.timer = this.setTimer(() => this.endRace(room), FINISH_GRACE_MS);
      this.broadcast(room, { type: 'grace', ms: FINISH_GRACE_MS });
    }
    this.broadcast(room, { type: 'finished', id: player.id, timeMs: player.finishMs });
    this.assignBotDriver(room);
    this.checkRaceOver(room);
    return undefined;
  }

  forfeit(player) {
    const room = player.room;
    if (!room || (room.state !== 'racing' && room.state !== 'countdown') || player.finished) return;
    player.forfeit = true;
    const now = this.now();
    this.sampleReplay(room, now);
    room.replay?.events.push({
      tMs: Math.max(0, now - room.startedAt), type: 'left', id: player.id,
    });
    this.broadcast(room, { type: 'left', id: player.id });
    this.assignBotDriver(room);
    this.checkRaceOver(room);
  }

  checkRaceOver(room) {
    if (room.state !== 'racing' && room.state !== 'countdown') return;
    const active = room.members.filter((m) => !m.forfeit);
    if (active.every((m) => m.finished)) this.endRace(room);
  }

  endRace(room) {
    if (!this.rooms.has(room.code) || (room.state !== 'racing' && room.state !== 'countdown')) return;
    this.clearTimer(room.timer);
    room.timer = null;
    const finishers = room.members.filter((m) => m.finished);
    const entries = [...room.members, ...room.bots];
    // Finishers by the server clock, then everyone else by distance covered.
    const done = entries.filter((m) => m.finished).sort((a, b) => a.finishMs - b.finishMs);
    const running = entries.filter((m) => !m.finished)
      .sort((a, b) => this.progressOf(room, b) - this.progressOf(room, a));
    const order = [...done, ...running];
    room.results = order.map((m, index) => ({
      id: m.id,
      name: m.name,
      carId: m.carId,
      position: index + 1,
      finished: m.finished,
      timeMs: m.finishMs,
      bestLap: m.bestLap,
      ...(m.bot ? { bot: true } : {}),
    }));
    const replay = this.finalizeReplay(room, this.now());
    if (replay) this.onRaceRecording?.(room, replay);
    room.state = 'lobby';
    room.bots = [];
    room.botDriverId = null;
    for (const m of room.members) {
      m.ready = false;
      this.resetRaceFields(m);
    }
    this.broadcast(room, {
      type: 'results', results: room.results, total: order.length,
      replayId: replay?.id || null,
    });
    // Ranked hook (Cloudflare backend): only drivers who finished are rated.
    // Bots and guests are never rated.
    const rated = finishers.filter((m) => !m.conn.guest).sort((a, b) => a.finishMs - b.finishMs);
    if (rated.length >= 2) this.onRaceResults?.(room, rated);
    this.broadcastRoom(room);
  }

  /* ───────────────────────── bots ───────────────────────── */

  /** Bots for the empty grid slots, in cars like the humans brought. */
  makeBots(room, count, firstGrid) {
    const bots = [];
    if (count <= 0) return bots;
    const humanCars = room.members.map((m) => CARS.find((c) => c.id === m.carId)).filter(Boolean);
    const categories = new Set(humanCars.map((c) => c.category));
    let pool = CARS.filter((c) => !c.model && categories.has(c.category));
    if (pool.length < 2) pool = CARS.filter((c) => !c.model);
    const names = [...BOT_NAMES];
    for (let i = 0; i < count; i++) {
      const def = pool[randomBytes(1)[0] % pool.length];
      const name = names.splice(randomBytes(1)[0] % names.length, 1)[0];
      bots.push({
        id: `b_${randomBytes(4).toString('hex')}`,
        bot: true,
        name,
        carId: def.id,
        look: normalizeLook(def, {}),
        grid: firstGrid + i,
        finished: false,
        finishMs: null,
        bestLap: null,
        last: null,
      });
    }
    return bots;
  }

  publicBot(b) {
    return { id: b.id, name: b.name, carId: b.carId, look: b.look, grid: b.grid, bot: true };
  }

  /** Distance covered (laps and metres) from the last relayed pose. */
  progressOf(room, entry) {
    const circuit = CIRCUITS.find((c) => c.id === room.circuitId);
    const pose = entry.last;
    return pose ? pose.c * (circuit?.length || 1000) + pose.d : -1;
  }

  /**
   * The bots are driven on one player's machine: the first driver still
   * racing. Re-picked whenever that driver finishes, forfeits or leaves.
   */
  assignBotDriver(room, announce = true) {
    if (!room.bots?.length) return;
    const racing = room.members.find((m) => !m.finished && !m.forfeit);
    const next = racing?.id || null;
    if (next === room.botDriverId) return;
    room.botDriverId = next;
    if (announce) this.broadcast(room, { type: 'botdriver', id: next });
  }

  /** A bot still racing whose seat a newcomer can take. */
  freeBotSeat(room) {
    if (room.state !== 'racing' || room.mode === 'roam' || room.firstFinishAt) return null;
    if (room.members.length >= ROOM_SIZE) return null;
    const open = (room.bots || []).filter((b) => !b.finished);
    if (!open.length) return null;
    // The bot running last: the newcomer starts where it is.
    return open.sort((a, b) => this.progressOf(room, a) - this.progressOf(room, b))[0];
  }

  /** Put a late joiner into a race under way in place of a bot. */
  takeBotSeat(player, room) {
    const bot = this.freeBotSeat(room);
    if (!bot) return this.error(player, 'That race has no free seat right now.');
    this.leaveRoom(player);
    room.bots = room.bots.filter((b) => b !== bot);
    player.room = room;
    player.ready = false;
    this.resetRaceFields(player);
    player.grid = bot.grid;
    player.last = bot.last;
    room.members.push(player);
    const now = this.now();
    const rec = room.replay;
    if (rec) {
      rec.byId[player.id] = rec.byId[bot.id];
      delete rec.byId[bot.id];
      rec.players[bot.grid] = {
        id: player.id, name: player.name, carId: player.carId, look: { ...player.look }, grid: bot.grid,
      };
      rec.events.push({ tMs: Math.max(0, now - room.startedAt), type: 'takeover', id: player.id, from: bot.id });
    }
    const pub = this.publicPlayer(player, room);
    for (const m of room.members) {
      if (m !== player) m.conn.send({ type: 'takeover', botId: bot.id, player: pub, pose: bot.last });
    }
    this.assignBotDriver(room);
    player.conn.send({
      type: 'start',
      raceId: room.raceId,
      late: true,
      startIn: 0,
      elapsedMs: Math.max(0, now - room.startedAt),
      circuitId: room.circuitId,
      laps: room.laps,
      players: room.members.map((m) => this.publicPlayer(m, room)),
      bots: room.bots.map((b) => this.publicBot(b)),
      botDriverId: room.botDriverId,
      replaced: { id: bot.id, name: bot.name },
      pose: bot.last,
      // Where everyone else is right now, so their cars do not start on the grid.
      states: Object.fromEntries([...room.members, ...room.bots]
        .filter((m) => m !== player && m.last).map((m) => [m.id, m.last])),
    });
    this.broadcastRoom(room);
    return room;
  }

  /** Positions of every bot, sent in one batch by the bot driver. */
  relayBots(player, msg) {
    const room = player.room;
    if (!room || room.botDriverId !== player.id || !Array.isArray(msg.s)) return;
    if (room.state !== 'racing' && room.state !== 'countdown') return;
    const now = this.now();
    const rate = (player.botRate ||= { start: 0, count: 0 });
    if (now - rate.start >= 1000) {
      rate.start = now;
      rate.count = 0;
    }
    if (++rate.count > BOT_STATE_RATE) return;
    for (const row of msg.s.slice(0, ROOM_SIZE)) {
      if (!Array.isArray(row)) continue;
      const [id, x, z, h, s, d, c, f] = row;
      const bot = room.bots.find((b) => b.id === id);
      if (!bot || bot.finished) continue;
      if (!finite(x, -1e4, 1e4) || !finite(z, -1e4, 1e4) || !finite(h, -1e3, 1e3)
        || !finite(s, -200, 200) || !finite(d, 0, 1e5) || !Number.isInteger(c) || c < 0 || c > 100) continue;
      const out = {
        type: 'state', id: bot.id, x, z, h, s, d, c, f: Number.isInteger(f) ? f & 0xff : 0,
      };
      bot.last = out;
      this.recordPose(room, bot, out, now);
      for (const m of room.members) if (m !== player) m.conn.send(out);
    }
  }

  /** The bot driver reports a bot crossing the line for the last time. */
  botFinish(player, { id }) {
    const room = player.room;
    if (!room || room.botDriverId !== player.id || room.state !== 'racing') return;
    const bot = room.bots.find((b) => b.id === id);
    if (!bot || bot.finished) return;
    const circuit = CIRCUITS.find((c) => c.id === room.circuitId);
    const minMs = (((circuit?.length || 500) * room.laps) / MAX_AVG_SPEED) * 1000;
    const now = this.now();
    if (now - room.startedAt < minMs) return;
    bot.finished = true;
    bot.finishMs = Math.max(0, now - room.startedAt);
    room.replay?.events.push({ tMs: bot.finishMs, type: 'finished', id: bot.id });
    this.broadcast(room, { type: 'finished', id: bot.id, timeMs: bot.finishMs });
  }

  /* ───────────────────────── messages ───────────────────────── */

  publicPlayer(m, room) {
    return {
      id: m.id,
      name: m.name,
      carId: m.carId,
      look: m.look,
      ready: m.id === room.hostId || m.ready,
      host: m.id === room.hostId,
      grid: m.grid,
      ...(m.conn.guest ? { guest: true } : {}),
    };
  }

  /** Open public rooms waiting in the lobby, fullest first (max 20). */
  publicRooms() {
    const out = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.state !== 'lobby' || room.members.length >= ROOM_SIZE) continue;
      const host = room.members.find((m) => m.id === room.hostId) || room.members[0];
      out.push({
        code: room.code, host: host?.name || '', circuitId: room.circuitId,
        laps: room.laps, players: room.members.length, size: ROOM_SIZE,
      });
    }
    return out.sort((a, b) => b.players - a.players).slice(0, 20);
  }

  /** Public races under way, with whether a newcomer can take a bot's seat. */
  liveRaces() {
    const out = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.mode === 'roam' || room.state === 'lobby') continue;
      const host = room.members.find((m) => m.id === room.hostId) || room.members[0];
      const leader = Math.max(0, ...[...room.members, ...(room.bots || [])].map((m) => m.last?.c || 0));
      out.push({
        code: room.code, host: host?.name || '', circuitId: room.circuitId, laps: room.laps,
        players: room.members.length, bots: (room.bots || []).filter((b) => !b.finished).length,
        size: ROOM_SIZE, lap: Math.min(room.laps, Math.max(1, leader)), state: room.state,
        joinable: !!this.freeBotSeat(room),
      });
    }
    return out.sort((a, b) => Number(b.joinable) - Number(a.joinable) || b.players - a.players).slice(0, 20);
  }

  /** Everyone connected right now, accounts and guests, and what they do. */
  presence() {
    const list = [];
    let guests = 0;
    for (const p of this.players.values()) {
      if (p.conn.guest) guests += 1;
      const room = p.room;
      const status = !room ? 'menu'
        : room.mode === 'roam' ? 'city'
          : room.state === 'lobby' ? 'lobby' : 'racing';
      list.push({
        name: p.name,
        guest: !!p.conn.guest,
        status,
        // Only public rooms are shared, so private codes stay private.
        code: room && (room.isPublic || room.mode === 'roam') ? room.code : null,
      });
    }
    const order = { racing: 0, city: 1, lobby: 2, menu: 3 };
    list.sort((a, b) => order[a.status] - order[b.status] || Number(a.guest) - Number(b.guest));
    return { total: this.players.size, guests, players: list.slice(0, PRESENCE_LIMIT) };
  }

  snapshot(room) {
    return {
      code: room.code,
      mode: room.mode || 'race',
      public: room.isPublic,
      hostId: room.hostId,
      circuitId: room.circuitId,
      laps: room.laps,
      state: room.state,
      size: ROOM_SIZE,
      canStart: this.canStart(room),
      fillBots: !!room.fillBots,
      bots: (room.bots || []).map((b) => this.publicBot(b)),
      botDriverId: room.botDriverId || null,
      players: room.members.map((m) => this.publicPlayer(m, room)),
      // Late roam joiners position the existing cars from this snapshot.
      ...(room.mode === 'roam' ? { states: room.states } : {}),
    };
  }

  broadcastRoom(room) {
    this.broadcast(room, { type: 'room', room: this.snapshot(room) });
  }

  broadcast(room, message) {
    for (const m of room.members) m.conn.send(message);
  }

  stats() {
    return { rooms: this.rooms.size, players: this.players.size };
  }
}
