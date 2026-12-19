import assert from 'node:assert/strict';
import test from 'node:test';
import { handleError, HttpError } from '../server/src/http-errors.js';

const cases = [
  ['U06-01. Прикладная ошибка возвращает статус, сообщение и ошибки полей',
    new HttpError(409, 'CART_CHANGED', 'Корзина изменилась', { quantity: 'Недопустимое количество' }),
    409, 'CART_CHANGED', 'Корзина изменилась', { quantity: 'Недопустимое количество' }],
  ['U06-02. Некорректный JSON', { type: 'entity.parse.failed' }, 400, 'INVALID_JSON'],
  ['U06-03. Превышение размера тела запроса', { type: 'entity.too.large' }, 413, 'BODY_TOO_LARGE'],
  ['U06-04. Сетевой сбой связи с БД', { code: 'ECONNREFUSED' }, 503, 'DATABASE_UNAVAILABLE'],
  ['U06-05. Остановка сервера БД', { code: '57P01' }, 503, 'DATABASE_UNAVAILABLE'],
  ['U06-06. Ошибка соединения класса SQLSTATE 08', { code: '08006' }, 503, 'DATABASE_UNAVAILABLE'],
  ['U06-07. Неизвестная ошибка без раскрытия деталей', new Error('private database detail'), 500, 'INTERNAL_ERROR'],
];

for (const [description, error, status, code, message, fields] of cases) {
  test(description, (context) => {
    context.mock.method(console, 'error', () => {});
    const response = {
      status(actual) { assert.equal(actual, status); return this; },
      json(body) {
        assert.equal(body.error.code, code);
        assert.ok(body.error.message);
        assert.equal(JSON.stringify(body).includes('private database detail'), false);
        if (message) assert.deepEqual(body.error, { code, message, fields });
        return body;
      },
    };
    const result = handleError(error, {}, response, () => assert.fail('Unexpected next()'));
    assert.equal(result.error.code, code);
  });
}

test('U06-08. После отправки заголовков исходная ошибка передаётся next', () => {
  const issue = new Error('late error');
  let observed;
  handleError(issue, {}, { headersSent: true }, (error) => { observed = error; });
  assert.equal(observed, issue);
});
