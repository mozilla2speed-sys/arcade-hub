/**
 * The «Рекорды» window: the best results of all players, measured by the server
 * (GET /api/records). User text only goes through textContent.
 */
import type { GameId, Leaderboard } from '../../shared/src/messages.js';
import { TRACKS, type TrackId } from '../../shared/src/games/car/tracks.js';
import { getCar } from '../../shared/src/games/car/cars.js';
import { formatTime } from './games/car/hud.js';

const byId = (id: string) => document.getElementById(id)!;

function el(tag: string, className: string, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

let board: Leaderboard | null = null;
let shownTrack: TrackId = TRACKS[0].id;
let shownGame: GameId = 'car';
let myNick = '';

function render() {
  const list = byId('recordsList');
  const tabs = byId('recordsTabs');
  tabs.hidden = shownGame !== 'car';
  if (shownGame === 'car') {
    tabs.replaceChildren(
      ...TRACKS.map((t) => {
        const b = el('button', 'chip', t.name) as HTMLButtonElement;
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(t.id === shownTrack));
        b.addEventListener('click', () => {
          shownTrack = t.id;
          render();
        });
        return b;
      }),
    );
  }
  byId('recordsTitle').textContent = shownGame === 'car' ? 'Рекорды круга' : 'Рекорды «Чёрной дыры»';
  if (!board) {
    list.replaceChildren(el('li', 'empty', 'Загрузка…'));
    return;
  }
  const rows =
    shownGame === 'car'
      ? (board.laps[shownTrack] ?? []).map((r) => ({ nick: r.nick, value: formatTime(r.seconds), extra: getCar(r.car).name }))
      : board.hole.map((r) => ({ nick: r.nick, value: `${r.score} оч.`, extra: '' }));
  list.replaceChildren(
    ...(rows.length
      ? rows.map((r, i) => {
          const li = el('li', r.nick.trim().toLowerCase() === myNick ? 'me' : '');
          li.append(el('span', 'place', String(i + 1)), el('b', 'nick', r.nick), el('small', 'extra', r.extra), el('span', 'value', r.value));
          return li;
        })
      : [el('li', 'empty', 'Пока пусто: сыграйте и станьте первым')]),
  );
  byId('recordsNote').textContent = board.stored ? '' : 'Таблица хранится до перезапуска сервера.';
}

/** Open the window for a game; `nick` is highlighted and checked for a real name. */
export async function openLeaderboard(game: GameId, track: TrackId, nick: string) {
  shownGame = game;
  shownTrack = track;
  myNick = nick.trim().toLowerCase();
  byId('recordsHint').hidden = myNick !== '' && myNick !== 'гонщик';
  byId('recordsDialog').hidden = false;
  byId('recordsClose').focus();
  render();
  try {
    const res = await fetch('/api/records');
    board = (await res.json()) as Leaderboard;
  } catch {
    board = { laps: {}, hole: [], stored: false };
    byId('recordsNote').textContent = 'Не удалось загрузить таблицу. Проверьте связь.';
  }
  render();
}

export function bindLeaderboard() {
  const dialog = byId('recordsDialog');
  const close = () => {
    dialog.hidden = true;
  };
  byId('recordsClose').addEventListener('click', close);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
}
