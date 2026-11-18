import { randomBytes, timingSafeEqual } from 'node:crypto';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { HttpError } from './http-errors.js';

const SessionStore = connectPgSimple(session);
const cookieName = 'creamly.sid';
const readMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const tokenFormat = /^[0-9a-f]{64}$/;

export function newCsrfToken() {
  return randomBytes(32).toString('hex');
}

export function protectWrites(appOrigin) {
  return (request, _response, next) => {
    if (readMethods.has(request.method)) return next();

    if (request.get('Origin') !== appOrigin) {
      throw new HttpError(403, 'ORIGIN_FORBIDDEN', 'Запрос должен быть отправлен со страницы Creamly.');
    }

    const token = request.get('X-CSRF-Token');
    const savedToken = request.session.csrfToken;
    if (!tokenFormat.test(savedToken ?? '') || !tokenFormat.test(token ?? '')
      || !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(savedToken, 'hex'))) {
      throw new HttpError(403, 'CSRF_INVALID', 'Защита запроса устарела. Обновите страницу и повторите действие.');
    }
    return next();
  };
}

export function createSessions(pool, { secret, ttlSeconds, secure }) {
  const cookie = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
  const middleware = session({
    store: new SessionStore({
      pool,
      schemaName: 'creamly',
      tableName: 'sessions',
      createTableIfMissing: false,
      ttl: ttlSeconds,
      disableTouch: true,
      errorLog: () => console.error('Ошибка обслуживания таблицы сессий.'),
    }),
    name: cookieName,
    secret,
    cookie: { ...cookie, maxAge: ttlSeconds * 1000 },
    resave: false,
    saveUninitialized: false,
  });

  return {
    middleware,
    clearCookie: (response) => response.clearCookie(cookieName, cookie),
  };
}
