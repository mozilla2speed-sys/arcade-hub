/**
 * Playing in a local network: one computer runs `npm run lan`, the others open
 * its address. The menu then shows that address and a QR code for phones.
 */

/** true when the page comes from this computer or a home/office network. */
export function onLocalNetwork(host = location.hostname): boolean {
  return (
    isThisComputer(host) ||
    host.endsWith('.local') ||
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  );
}

function isThisComputer(host: string) {
  return host === 'localhost' || host.startsWith('127.') || host === '[::1]';
}

/** Addresses of the game server in the local network, empty when there are none. */
export async function loadLanUrls(): Promise<string[]> {
  if (!onLocalNetwork()) return [];
  try {
    const res = await fetch('/api/lan', { signal: AbortSignal.timeout(3000) });
    const data = (await res.json()) as { urls?: unknown };
    return Array.isArray(data.urls) ? data.urls.filter((u): u is string => typeof u === 'string') : [];
  } catch {
    return []; // dev server or an old server: no LAN info
  }
}

/**
 * Where friends can reach this game. `localhost` means nothing on their phone,
 * so the host's network address is used instead.
 */
export function shareOrigin(urls: string[]): string {
  return isThisComputer(location.hostname) && urls[0] ? urls[0] : location.origin;
}

/** Draw `text` as a QR code filling the canvas. The library loads only when needed. */
export async function drawQr(canvas: HTMLCanvasElement, text: string): Promise<void> {
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const cell = Math.floor(256 / (count + 8));
  const size = cell * (count + 8);
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, size, size);
  g.fillStyle = '#000000';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) g.fillRect((c + 4) * cell, (r + 4) * cell, cell, cell);
    }
  }
}
