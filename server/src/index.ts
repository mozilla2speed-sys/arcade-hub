import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import path from 'path';
import { fileURLToPath } from 'url';
import { RoomManager, safeSend } from './rooms/RoomManager.js';
import { MAX_MESSAGE_BYTES } from './rooms/protocol.js';
import { RateLimiter } from './rooms/RateLimiter.js';
import { ConnectionLimit, clientKey, maxPerIp } from './rooms/ConnectionLimit.js';
import { lanUrls, terminalQr } from './lan.js';
import { RecordBook } from './records/RecordBook.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
// `npm run lan`: a computer at home serves the game to phones on its Wi-Fi
const lanMode = process.argv.includes('--lan');
const isProd = process.env.NODE_ENV === 'production' || lanMode;
const HEARTBEAT_MS = 30_000;
// Render sets this variable on every service
const onRender = process.env.RENDER === 'true';
const connections = new ConnectionLimit(maxPerIp(process.env.MAX_CONNECTIONS_PER_IP));
let warnedUnknownClient = false;

// in LAN mode the console is for people: keep it quiet apart from problems
const app = Fastify({ logger: lanMode ? { level: 'warn' } : true });
const records = new RecordBook((msg, err) => app.log.warn({ err }, msg));
if (await records.connect(process.env.DATABASE_URL, process.env.DATABASE_SSL)) {
  app.log.info('records are kept in the database');
}
app.addHook('onClose', async () => records.close());
const rooms = new RoomManager(records);

await app.register(websocket, { options: { maxPayload: MAX_MESSAGE_BYTES } });

// Drop connections that stopped answering pings (e.g. a phone that lost network)
const alive = new WeakSet<object>();
const heartbeat = setInterval(() => {
  for (const client of app.websocketServer.clients) {
    if (!alive.has(client)) {
      client.terminate();
      continue;
    }
    alive.delete(client);
    client.ping();
  }
}, HEARTBEAT_MS);
app.addHook('onClose', async () => clearInterval(heartbeat));

// Connections that never joined a game, or went silent in one
const idleSweep = setInterval(() => {
  const closed = rooms.closeIdle();
  if (closed > 0) app.log.info({ closed }, 'closed idle connections');
}, 5_000);
app.addHook('onClose', async () => clearInterval(idleSweep));

// Health check for cron-job.org / Render keep-alive
app.get('/health', async () => {
  const stats = rooms.getStats();
  return { ok: true, uptime: process.uptime(), ...stats };
});

app.get('/api/stats', async () => rooms.getStats());

// The shared table of records: results the server itself measured
app.get('/api/records', async (_req, reply) => {
  reply.header('Cache-Control', 'public, max-age=10');
  return records.snapshot();
});

// Addresses of this computer in its local network, so the menu can show friends
// where to connect. A hosted server has nothing useful to show.
app.get('/api/lan', async () => ({ urls: onRender ? [] : lanUrls(PORT) }));

// WebSocket endpoint
app.register(async function (fastify) {
  fastify.get('/ws', { websocket: true }, (socket, req) => {
    const key = clientKey(req.headers, req.socket.remoteAddress, onRender);
    if (key === null && !warnedUnknownClient) {
      warnedUnknownClient = true;
      app.log.warn('client address unknown: the per-IP connection limit is not applied');
    }
    const release = connections.acquire(key);
    if (!release) {
      app.log.warn('connection refused: too many from one address');
      // without a listener a socket error would take down the whole process
      socket.on('error', () => {});
      safeSend(socket, {
        type: 'error',
        message: 'Слишком много подключений из вашей сети. Закройте лишние вкладки и попробуйте снова.',
      });
      socket.close(1013, 'too many connections');
      return;
    }

    const player = rooms.createPlayer(socket);
    const limiter = new RateLimiter();
    alive.add(socket);
    socket.on('pong', () => alive.add(socket));

    socket.on('message', (raw) => {
      if (socket.readyState !== socket.OPEN) return;
      if (!limiter.allow()) {
        socket.close(1008, 'rate limit');
        return;
      }
      // An exception here would otherwise take down the whole process
      try {
        rooms.handleMessage(player, raw.toString());
      } catch (err) {
        app.log.error(err, 'failed to handle message');
        socket.close(1011, 'internal error');
      }
    });

    socket.on('close', () => {
      release();
      rooms.disconnect(player);
    });

    socket.on('error', () => {
      rooms.disconnect(player);
    });
  });
});

// Serve built client in production
if (isProd) {
  // When running via tsx from repo root: dist/client
  const clientDir = path.join(process.cwd(), 'dist', 'client');
  await app.register(fastifyStatic, {
    root: clientDir,
    prefix: '/',
  });
  // SPA fallback
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/ws') || req.url.startsWith('/api') || req.url.startsWith('/health')) {
      return reply.code(404).send({ error: 'not found' });
    }
    return reply.sendFile('index.html');
  });
} else {
  app.get('/', async () => ({
    message: 'Turbo Poyga server (dev). Client runs on Vite :5173',
  }));
}

try {
  await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`Turbo Poyga listening on :${PORT}`);
  if (lanMode) printLanHelp();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

function printLanHelp() {
  const urls = lanUrls(PORT);
  console.log('');
  console.log('  TURBO POYGA: игра в локальной сети');
  console.log(`  На этом компьютере: http://localhost:${PORT}`);
  if (urls.length === 0) {
    console.log('  Сеть не найдена: подключите компьютер к Wi-Fi или кабелю и перезапустите.');
    return;
  }
  console.log('  Друзьям в той же Wi-Fi сети открыть в браузере:');
  for (const url of urls) console.log(`    ${url}`);
  console.log('');
  console.log(terminalQr(urls[0]));
  console.log('');
  console.log('  Если не открывается: разрешите Node.js доступ к сети в брандмауэре.');
  console.log('  Остановить сервер: Ctrl+C');
}
