/** Board and results of «Сумо». User text only goes through textContent. */
import type { SumoCarView, SumoResultRow } from '../../../../shared/src/messages.js';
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

/** Cars still on the arena first, then by rounds won. */
export function updateSumoBoard(cars: SumoCarView[], myId: string, roomCode: string) {
  setText('roomName', `Комната: ${roomCode}`);
  const order = [...cars].sort((a, b) => Number(a.out ?? false) - Number(b.out ?? false) || b.wins - a.wins);
  const looks = JSON.stringify(order.map((c) => [c.id, c.nick, c.color, c.out, c.wins]));
  if (looks === shown) return;
  shown = looks;
  byId('boardList').replaceChildren(
    ...order.map((c) => {
      const row = el('div', `row${c.id === myId ? ' me' : ''}${c.out ? ' out' : ''}`);
      const dot = el('i', 'dot');
      dot.style.background = CAR_COLORS[c.color]?.hex ?? '#888';
      row.append(
        dot,
        el('span', 'name', `${c.nick}${c.id === myId ? ' (вы)' : c.bot ? ' · бот' : ''}`),
        el('span', 'status', `побед: ${c.wins}`),
      );
      return row;
    }),
  );
}

export function resetSumoBoard() {
  shown = '';
}

export function showSumoResults(rows: SumoResultRow[], myId: string) {
  const mine = rows.find((r) => r.id === myId);
  const draw = rows.filter((r) => r.place === 1).length !== 1;
  setText('resultsTitle', mine?.place === 1 && !draw ? 'ПОБЕДА!' : 'РАУНД ОКОНЧЕН');
  setText(
    'resultsSummary',
    !mine ? 'Вы выйдете на арену в следующем раунде' : draw ? 'Ничья: последние упали вместе' : `Вы заняли ${mine.place}-е место`,
  );
  byId('resultsList').replaceChildren(
    ...rows.map((r) => {
      const row = el('div', r.id === myId ? 'result me' : 'result');
      const who = el('div', 'who');
      who.append(el('b', '', r.bot ? `${r.nick} · бот` : r.nick));
      row.append(el('span', 'place', String(r.place)), who, el('span', 'time', `побед: ${r.wins}`));
      return row;
    }),
  );
  byId('results').classList.add('show');
}
