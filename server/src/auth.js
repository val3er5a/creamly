import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { Router } from 'express';
import { HttpError } from './http-errors.js';
import { newCsrfToken } from './security.js';

const bcryptCost = 12;

function credentials(body, register) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  const fields = {};

  if (register && (!name || name.includes('\0') || [...name].length > 100)) {
    fields.name = 'Укажите имя длиной до 100 символов.';
  }
  if (email.includes('\0') || [...email].length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    fields.email = 'Укажите корректный адрес электронной почты.';
  }
  if (typeof password !== 'string' || password.length === 0 || password.includes('\0')
    || Buffer.byteLength(password, 'utf8') > 72) {
    fields.password = 'Введите пароль длиной до 72 байт.';
  } else if (register && [...password].length < 8) {
    fields.password = 'Пароль должен содержать не менее 8 символов.';
  }
  if (register && (typeof body?.confirmPassword !== 'string' || body.confirmPassword !== password)) {
    fields.confirmPassword = 'Пароли должны совпадать.';
  }
  if (Object.keys(fields).length) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Проверьте поля формы.', fields);
  }

  return { name, email, password };
}

function sessionAction(request, action) {
  return new Promise((resolve, reject) => {
    request.session[action]((error) => error ? reject(error) : resolve());
  });
}

export async function createAuth(pool, clearCookie) {
  const router = Router();
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), bcryptCost);

  async function requireUser(request, response, next) {
    const userId = request.session.userId;
    if (!userId) throw new HttpError(401, 'AUTH_REQUIRED', 'Войдите в аккаунт.');

    const { rows: [user] } = await pool.query(
      'SELECT user_id::text AS id, name, email, role FROM creamly.users WHERE user_id = $1',
      [userId],
    );
    if (!user) {
      await sessionAction(request, 'destroy');
      clearCookie(response);
      throw new HttpError(401, 'AUTH_REQUIRED', 'Войдите в аккаунт.');
    }
    request.user = user;
    return next();
  }

  function requireRole(role) {
    return [requireUser, (request, _response, next) => {
      if (request.user.role !== role) {
        throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для этого действия.');
      }
      return next();
    }];
  }

  router.get('/csrf', (request, response) => {
    request.session.csrfToken ??= newCsrfToken();
    response.json({ csrfToken: request.session.csrfToken });
  });

  router.post('/register', async (request, response) => {
    const { name, email, password } = credentials(request.body, true);
    const hash = await bcrypt.hash(password, bcryptCost);
    try {
      const { rows: [buyer] } = await pool.query(
        'SELECT creamly.register_buyer($1, $2, $3)::text AS id',
        [name, email, hash],
      );
      response.status(201).json({ userId: buyer.id });
    } catch (error) {
      if (error.code === '23505' && error.constraint === 'users_email_key') {
        throw new HttpError(409, 'EMAIL_TAKEN', 'Этот адрес уже зарегистрирован.', {
          email: 'Укажите другой адрес или войдите в аккаунт.',
        });
      }
      throw error;
    }
  });

  router.post('/login', async (request, response) => {
    const { email, password } = credentials(request.body, false);
    const { rows: [account] } = await pool.query(
      'SELECT user_id::text AS id, name, email, role, password_hash FROM creamly.users WHERE email = lower(btrim($1))',
      [email],
    );
    const valid = await bcrypt.compare(password, account?.password_hash ?? dummyHash);
    if (!account || !valid) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Неверный адрес электронной почты или пароль.');
    }

    await sessionAction(request, 'regenerate');
    request.session.userId = account.id;
    request.session.csrfToken = newCsrfToken();
    await sessionAction(request, 'save');

    const { id, name, role } = account;
    response.json({ user: { id, name, email: account.email, role }, csrfToken: request.session.csrfToken });
  });

  router.get('/me', requireUser, (request, response) => {
    response.json({ user: request.user });
  });

  router.post('/logout', requireUser, async (request, response) => {
    await sessionAction(request, 'destroy');
    clearCookie(response);
    response.sendStatus(204);
  });

  return { router, requireRole };
}
