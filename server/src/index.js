import express from 'express';
import pg from 'pg';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { createCatalog } from './catalog.js';
import { createBasket } from './basket.js';
import { createOrders } from './orders.js';
import { createAdmin } from './admin.js';
import { uploadsDirectory } from './product-images.js';
import { handleError, HttpError } from './http-errors.js';
import { createSessions, protectWrites } from './security.js';

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Задайте ${name} или запустите database/local.ps1 -Action Start.`);
  }
  return value;
}

function createPool(connectionString) {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 2000 });
  pool.on('error', (error) => {
    console.error('Потеряно подключение к PostgreSQL.', error.code ?? '');
  });
  return pool;
}

const serveClient = process.argv.includes('--serve');
const port = process.env.PORT ?? '3000';
const appOrigin = process.env.APP_ORIGIN ?? (serveClient ? 'http://127.0.0.1:' + port : 'http://127.0.0.1:5173');
const originUrl = new URL(appOrigin);
if (!['http:', 'https:'].includes(originUrl.protocol) || originUrl.origin !== appOrigin) {
  throw new Error('APP_ORIGIN должен содержать протокол, хост и при необходимости порт.');
}

const secret = required('SESSION_SECRET');
if (Buffer.byteLength(secret, 'utf8') < 32) {
  throw new Error('SESSION_SECRET должен содержать не менее 32 байт.');
}

const ttlSeconds = Number(process.env.SESSION_TTL_SECONDS ?? '86400');
if (!Number.isSafeInteger(ttlSeconds * 1000) || !Number.isInteger(ttlSeconds) || ttlSeconds < 1) {
  throw new Error('SESSION_TTL_SECONDS должен быть положительным целым числом.');
}

const catalogPool = createPool(required('DATABASE_CATALOG_URL'));
const authPool = createPool(required('DATABASE_AUTH_URL'));
const buyerPool = createPool(required('DATABASE_BUYER_URL'));
const adminPool = createPool(required('DATABASE_ADMIN_URL'));
const sessionPool = createPool(required('DATABASE_SESSION_URL'));
const secure = originUrl.protocol === 'https:';
const sessions = createSessions(sessionPool, { secret, ttlSeconds, secure });
const auth = await createAuth(authPool, sessions.clearCookie);

const app = express();

app.disable('x-powered-by');
if (secure) app.set('trust proxy', 'loopback');

app.get('/api/health', async (_request, response) => {
  try {
    await catalogPool.query('SELECT 1 FROM creamly.v_catalog LIMIT 1');
    response.json({ status: 'ok' });
  } catch {
    response.status(503).json({ status: 'unavailable' });
  }
});

app.use('/api', (_request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
});
app.use('/api', createCatalog(catalogPool));

for (const directory of [uploadsDirectory, ...['../catalog-images/', '../../database/demo_uploads/']
  .map((path) => fileURLToPath(new URL(path, import.meta.url)))]) {
  app.use('/media/products', express.static(directory, {
    index: false,
    redirect: false,
    setHeaders: (response) => response.setHeader('X-Content-Type-Options', 'nosniff'),
  }));
}

app.use('/api', sessions.middleware, protectWrites(appOrigin), express.json({ limit: '16kb' }));
app.use('/api/auth', auth.router);
app.use('/api', createBasket(catalogPool, buyerPool, auth.requireRole('buyer')));
app.use('/api', createOrders(buyerPool, auth.requireRole('buyer')));
app.use('/api/admin', createAdmin(adminPool, auth.requireRole('admin')));
app.use('/api', (_request, _response, next) => {
  next(new HttpError(404, 'NOT_FOUND', 'Запрашиваемый ресурс не найден.'));
});
if (serveClient) {
  const clientDirectory = fileURLToPath(new URL('../../client/dist/', import.meta.url));
  const entry = join(clientDirectory, 'index.html');
  if (!existsSync(entry)) throw new Error('Сначала соберите клиент командой npm run build.');
  app.use(express.static(clientDirectory, { index: false, redirect: false }));
  app.get(/^(?!\/(?:api|media|assets)(?:\/|$)).*$/, (_request, response) => {
    response.set('Cache-Control', 'no-cache').sendFile('index.html', { root: clientDirectory });
  });
}
app.use(handleError);

app.listen(Number(port), '127.0.0.1', () => {
  console.log(`Creamly API: http://127.0.0.1:${port}/api/health`);
});
