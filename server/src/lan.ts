import { networkInterfaces } from 'node:os';
import qrcode from 'qrcode-generator';

/** Private IPv4 ranges a home or office network uses. */
export function isPrivateIPv4(address: string): boolean {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Addresses other devices on the same Wi-Fi can open, most likely first.
 * `nets` is for tests; by default the computer's own network cards are used.
 */
export function lanUrls(port: number, nets = networkInterfaces()): string[] {
  const found: string[] = [];
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family !== 'IPv4' || net.internal || net.address.startsWith('169.254.')) continue;
      found.push(net.address);
    }
  }
  // home networks first: virtual adapters often use other ranges
  found.sort((x, y) => Number(y.startsWith('192.168.')) - Number(x.startsWith('192.168.'))
    || Number(isPrivateIPv4(y)) - Number(isPrivateIPv4(x)));
  return found.map((address) => `http://${address}:${port}`);
}

/** A QR code drawn with characters, to scan from the terminal with a phone. */
export function terminalQr(text: string): string {
  const qr = qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  const dark = (r: number, c: number) => r >= 0 && c >= 0 && r < size && c < size && qr.isDark(r, c);
  const lines: string[] = [];
  // two rows per line with half blocks, plus a light border the scanner needs
  for (let r = -2; r < size + 2; r += 2) {
    let line = '';
    for (let c = -2; c < size + 2; c++) {
      const top = dark(r, c);
      const bottom = dark(r + 1, c);
      line += top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█';
    }
    lines.push(line);
  }
  return lines.join('\n');
}
