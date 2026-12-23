import { randomBytes } from 'crypto';
import type { WebSocket } from 'ws';
import {
  type GameId,
  type ClientMessage,
  type PlayerInfo,
  MAX_PLAYERS_PER_ROOM,
  MAX_NICK_LEN,
  MAX_CODE_LEN,
} from '../../../shared/src/messages.js';
import { CarRoom } from '../games/car/CarRoom.js';
import { HoleRoom } from '../games/hole/HoleRoom.js';
import { SumoRoom } from '../games/sumo/SumoRoom.js';
import type { RecordBook } from '../records/RecordBook.js';
import { BaseRoom, type PlayerSocket, safeSend } from './BaseRoom.js';
import { parseClientMessage } from './protocol.js';
import { InputQueue } from './InputQueue.js';
import { DEFAULT_CAR } from '../../../shared/src/games/car/cars.js';
import { DEFAULT_TRACK, type TrackId } from '../../../shared/src/games/car/tracks.js';

export type { PlayerSocket };
export { BaseRoom, safeSend };

/** A connection that has not joined a game by then is closed, ms. */
export const JOIN_TIMEOUT_MS = 30_000;
/**
 * A player in a game sends input 20 times a second; this long a silence is a
 * hidden tab or a frozen phone, and the place is better given to somebody else, ms.
 */
export const AFK_TIMEOUT_MS = 120_000;

export class RoomManager {
  private rooms = new Map<string, BaseRoom>();
  private players = new Map<string, PlayerSocket>();

  /** `records`: where people's results go; without it nothing is recorded */
  constructor(private readonly records?: RecordBook) {}

  createPlayer(ws: WebSocket): PlayerSocket {
    const id = randomBytes(8).toString('hex');
    const p: PlayerSocket = {
      id,
      ws,
      nick: 'Гонщик',
      car: DEFAULT_CAR,
      color: 0,
      room: null,
      inputs: new InputQueue(),
      lastSeen: Date.now(),
    };
    this.players.set(id, p);
    return p;
  }

  handleMessage(p: PlayerSocket, raw: string) {
    const msg = parseClientMessage(raw);
    if (msg) p.lastSeen = Date.now();
    if (!msg) {
      safeSend(p.ws, { type: 'error', message: 'bad message' });
      return;
    }

    switch (msg.type) {
      case 'join':
        this.handleJoin(p, msg);
        break;
      case 'input':
        if (p.room) p.inputs.push(msg.seq, msg.keys);
        break;
      case 'ping':
        safeSend(p.ws, { type: 'pong', t: msg.t });
        break;
      case 'leave':
        this.leaveRoom(p);
        break;
    }
  }

  private handleJoin(p: PlayerSocket, msg: Extract<ClientMessage, { type: 'join' }>) {
    this.leaveRoom(p);

    const nick = (msg.nick || 'Гонщик').trim().slice(0, MAX_NICK_LEN) || 'Гонщик';
    p.nick = nick;
    p.car = msg.car ?? DEFAULT_CAR;
    p.color = msg.color ?? 0;
    const map = msg.map ?? DEFAULT_TRACK;

    const game: GameId = msg.game;

    let room: BaseRoom | undefined;

    if (msg.quick) {
      room = this.findQuickRoom(game, map);
      if (!room) {
        let code = generateCode();
        while (this.rooms.has(code)) code = generateCode();
        // strangers come and go: bots make sure there is always a race
        room = this.createRoom(code, game, map, true, true);
        room.isPublic = true;
      }
    } else {
      const code =
        (msg.code || 'garage').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, MAX_CODE_LEN) ||
        'garage';
      room = this.rooms.get(code);
      if (!room) {
        room = this.createRoom(code, game, map, msg.bots ?? true, msg.weapons ?? true);
      } else if (room.game !== game) {
        safeSend(p.ws, { type: 'error', message: 'В этой комнате другая игра' });
        return;
      } else if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
        safeSend(p.ws, { type: 'room_full' });
        return;
      }
    }

    p.inputs.reset();
    room.add(p);

    const players: PlayerInfo[] = [...room.players.values()].map((pl) => ({
      id: pl.id,
      nick: pl.nick,
      car: pl.car,
      color: pl.color,
    }));

    safeSend(p.ws, {
      type: 'welcome',
      playerId: p.id,
      roomCode: room.code,
      game: room.game,
      map: room.map,
      players,
    });
  }

  /**
   * The open room a quick player should join, on any track: racing against somebody
   * matters more than the choice of track. Among several rooms, one that starts soon
   * wins over the chosen track, and the chosen track wins over a fuller room.
   */
  private findQuickRoom(game: GameId, map: TrackId): BaseRoom | undefined {
    let best: BaseRoom | undefined;
    let bestScore = -1;
    for (const r of this.rooms.values()) {
      if (!r.isPublic || r.game !== game || r.players.size >= MAX_PLAYERS_PER_ROOM) continue;
      // each criterion outweighs all those after it: a room holds fewer than 100 players
      const score = (r.startsSoon ? 200 : 0) + (r.map === map ? 100 : 0) + r.players.size;
      if (score > bestScore) {
        best = r;
        bestScore = score;
      }
    }
    return best;
  }

  private createRoom(code: string, game: GameId, map: TrackId, bots: boolean, weapons: boolean): BaseRoom {
    const records = this.records;
    const room: BaseRoom =
      game === 'sumo'
        ? new SumoRoom(code, { bots })
        : game === 'hole'
        ? new HoleRoom(code, { bots, onScore: records && ((nick, score) => records.addHole(nick, score)) })
        : new CarRoom(code, map, {
            bots,
            weapons,
            onLap: records && ((track, nick, car, seconds) => records.addLap(track, nick, car, seconds)),
          });
    this.rooms.set(code, room);
    return room;
  }

  leaveRoom(p: PlayerSocket) {
    if (p.room) {
      const room = p.room;
      room.remove(p);
      if (room.players.size === 0) {
        this.rooms.delete(room.code);
      }
    }
  }

  disconnect(p: PlayerSocket) {
    this.leaveRoom(p);
    this.players.delete(p.id);
  }

  /**
   * Close connections nobody uses: never joined a game, or silent in one for long.
   * Returns how many were closed. Called every few seconds by the server.
   */
  closeIdle(now = Date.now()): number {
    let closed = 0;
    for (const p of this.players.values()) {
      const since = now - (p.lastSeen ?? now);
      const limit = p.room ? AFK_TIMEOUT_MS : JOIN_TIMEOUT_MS;
      if (since < limit) continue;
      safeSend(p.ws, {
        type: 'error',
        message: p.room ? 'Вы долго не играли, и соединение закрыто. Нажмите «Играть», чтобы вернуться.' : 'Соединение закрыто: игра не началась.',
      });
      // the close event then removes the player as usual
      p.ws.close(4000, 'idle');
      p.lastSeen = Infinity; // do not report it twice before the close arrives
      closed++;
    }
    return closed;
  }

  getStats() {
    const games = { car: { rooms: 0, players: 0 }, hole: { rooms: 0, players: 0 }, sumo: { rooms: 0, players: 0 } };
    for (const room of this.rooms.values()) {
      games[room.game].rooms++;
      // people only: bots are not "playing now"
      games[room.game].players += room.players.size;
    }
    return {
      rooms: this.rooms.size,
      players: this.players.size,
      games,
    };
  }
}

function generateCode(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
