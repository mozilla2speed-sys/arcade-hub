/** The leaderboard and results of «Чёрная дыра». User text only goes through textContent. */
import type { HoleResultRow, HoleView } from '../../../../shared/src/messages.js';
import { CAR_COLORS } from '../../../../shared/src/games/car/cars.js';
import { setText } from '../car/hud.js';

const byId = (id: string) => document.getElementById(id)!;

function el(tag: string, className: string, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

let shown = '';

/** Top five and the player, by score. */
export function updateHoleBoard(holes: HoleView[], myId: string, roomCode: string) {
  setText('holeRoom', `Комната: ${roomCode}`);
  const order = [...holes].sort((a, b) => b.score - a.score);
  const mine = order.findIndex((h) => h.id === myId);
  const rows = order.map((h, i) => ({ h, i })).filter(({ i }) => i < 5 || i === mine);
  const looks = JSON.stringify(rows.map(({ h, i }) => [h.id, h.nick, h.color, h.score, i]));
  if (looks === shown) return;
  shown = looks;
  byId('holeBoardList').replaceChildren(
    ...rows.map(({ h, i }) => {
      const row = el('div', h.id === myId ? 'row me' : 'row');
      const dot = el('i', 'dot');
      dot.style.background = CAR_COLORS[h.color]?.hex ?? '#888';
      row.append(
        dot,
        el('span', 'name', `${i + 1}. ${h.nick}${h.id === myId ? ' (вы)' : h.bot ? ' · бот' : ''}`),
        el('span', 'status', String(h.score)),
      );
      return row;
    }),
  );
}

export function resetHoleBoard() {
  shown = '';
  byId('holeBoardList').replaceChildren();
}

export function showHoleResults(rows: HoleResultRow[], myId: string, note = '') {
  const mine = rows.find((r) => r.id === myId);
  setText('resultsTitle', 'РАУНД ОКОНЧЕН');
  setText(
    'resultsSummary',
    (mine ? `Вы заняли ${mine.place}-е место · ${mine.score} очков` : 'Вы сыграете в следующем раунде') +
      (note ? ` · ${note}` : ''),
  );
  byId('resultsList').replaceChildren(
    ...rows.map((r) => {
      const row = el('div', r.id === myId ? 'result me' : 'result');
      const who = el('div', 'who');
      who.append(el('b', '', r.bot ? `${r.nick} · бот` : r.nick));
      who.append(el('small', '', `самая большая дыра ${r.size.toLocaleString('ru-RU')} м`));
      row.append(el('span', 'place', String(r.place)), who, el('span', 'time', `${r.score} оч.`));
      return row;
    }),
  );
  byId('results').classList.add('show');
}
