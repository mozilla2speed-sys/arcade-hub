import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NetworkInterfaceInfo } from 'node:os';
import { isPrivateIPv4, lanUrls, terminalQr } from '../server/src/lan.js';
import { onLocalNetwork } from '../client/src/lan.js';

const nic = (address: string, extra: Partial<NetworkInterfaceInfo> = {}) =>
  ({ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null, ...extra }) as NetworkInterfaceInfo;

test('LAN addresses: home network first, loopback and link-local skipped', () => {
  const urls = lanUrls(3000, {
    lo: [nic('127.0.0.1', { internal: true })],
    docker: [nic('172.17.0.1')],
    vpn: [nic('100.64.1.2')],
    wifi: [nic('192.168.1.23'), nic('fe80::1', { family: 'IPv6' })],
    broken: [nic('169.254.10.10')],
  });
  assert.deepEqual(urls, ['http://192.168.1.23:3000', 'http://172.17.0.1:3000', 'http://100.64.1.2:3000']);
});

test('private network ranges', () => {
  for (const a of ['10.0.0.5', '172.16.0.1', '172.31.255.1', '192.168.0.10']) assert.ok(isPrivateIPv4(a), a);
  for (const a of ['172.32.0.1', '8.8.8.8', '100.64.0.1']) assert.ok(!isPrivateIPv4(a), a);
});

test('the page knows when it comes from a local network', () => {
  for (const h of ['localhost', '127.0.0.1', '192.168.1.5', '10.1.2.3', '172.20.0.4', 'my-pc.local']) {
    assert.ok(onLocalNetwork(h), h);
  }
  for (const h of ['turbo-poyga.onrender.com', '8.8.8.8', '172.40.0.1']) assert.ok(!onLocalNetwork(h), h);
});

test('terminal QR code is square with a quiet border', () => {
  const lines = terminalQr('http://192.168.1.23:3000').split('\n');
  const width = lines[0].length;
  assert.ok(width >= 25);
  assert.ok(lines.every((l) => l.length === width));
  assert.match(lines[0], /^█+$/);
});
