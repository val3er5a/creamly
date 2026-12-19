import assert from 'node:assert/strict';
import test from 'node:test';
import { buyerTransaction } from '../server/src/buyer-db.js';

const readCommitted = 'BEGIN ISOLATION LEVEL READ COMMITTED';
const serializable = 'BEGIN ISOLATION LEVEL SERIALIZABLE';
const setBuyer = "SELECT set_config('creamly.user_id', $1, true)";
const key = "hashtextextended('creamly.cart:' || $1, 0)";
const lockTransaction = 'SELECT pg_advisory_xact_lock(' + key + ')';
const lockSession = 'SELECT pg_advisory_lock(' + key + ')';
const unlockSession = 'SELECT pg_advisory_unlock(' + key + ')';

function fixture(errors = {}) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push(params ? [sql, params] : [sql]);
      if (errors[sql]) throw errors[sql];
    },
    release(error) { calls.push(['release', error]); },
  };
  const pool = {
    async connect() {
      calls.push(['connect']);
      if (errors.connect) throw errors.connect;
      return client;
    },
  };
  return { calls, client, pool };
}

const buyer = '42';
const start = [['connect']];
const done = [['COMMIT'], ['release', undefined]];
const successes = [
  ['U05-01. Транзакция с настройками по умолчанию', {}, [[readCommitted], [setBuyer, [buyer]]]],
  ['U05-02. Блокировка корзины внутри обычной транзакции', { lockCart: true }, [[readCommitted], [setBuyer, [buyer]], [lockTransaction, [buyer]]]],
  ['U05-03. SERIALIZABLE без блокировки корзины', { serializable: true }, [[serializable], [setBuyer, [buyer]]]],
  ['U05-04. Блокировка до начала SERIALIZABLE и освобождение после COMMIT', { lockCart: true, serializable: true }, [[lockSession, [buyer]], [serializable], [setBuyer, [buyer]]], [[unlockSession, [buyer]]]],
];

for (const [description, options, queries, unlock = []] of successes) {
  test(description, async () => {
    const { pool, client, calls } = fixture();
    const result = await buyerTransaction(pool, buyer, (connection) => {
      assert.equal(connection, client);
      calls.push(['callback']);
      return 'result';
    }, options);
    assert.equal(result, 'result');
    assert.deepEqual(calls, [...start, ...queries, ['callback'], done[0], ...unlock, done[1]]);
  });
}

test('U05-05. Сбой подключения передаётся вызывающему коду', async () => {
  const error = new Error('connect failed');
  const { pool, calls } = fixture({ connect: error });
  await assert.rejects(buyerTransaction(pool, buyer, () => assert.fail()), (actual) => actual === error);
  assert.deepEqual(calls, start);
});

test('U05-06. Сбой операции вызывает ROLLBACK и освобождает соединение', async () => {
  const error = new Error('operation failed');
  const { pool, calls } = fixture();
  await assert.rejects(buyerTransaction(pool, buyer, () => { throw error; }), (actual) => actual === error);
  assert.deepEqual(calls, [...start, [readCommitted], [setBuyer, [buyer]], ['ROLLBACK'], done[1]]);
});

test('U05-07. Сбой COMMIT вызывает ROLLBACK и снятие блокировки', async () => {
  const error = new Error('commit failed');
  const { pool, calls } = fixture({ COMMIT: error });
  await assert.rejects(
    buyerTransaction(pool, buyer, () => {}, { lockCart: true, serializable: true }),
    (actual) => actual === error,
  );
  assert.deepEqual(calls, [...start, [lockSession, [buyer]], [serializable], [setBuyer, [buyer]],
    ['COMMIT'], ['ROLLBACK'], [unlockSession, [buyer]], done[1]]);
});

test('U05-08. Сбой ROLLBACK передаётся пулу, исходная ошибка сохраняется', async () => {
  const operation = new Error('operation failed');
  const rollback = new Error('rollback failed');
  const { pool, calls } = fixture({ ROLLBACK: rollback });
  await assert.rejects(
    buyerTransaction(pool, buyer, () => { throw operation; }, { lockCart: true, serializable: true }),
    (actual) => actual === operation,
  );
  assert.deepEqual(calls, [...start, [lockSession, [buyer]], [serializable], [setBuyer, [buyer]],
    ['ROLLBACK'], ['release', rollback]]);
});

test('U05-09. Сбой снятия блокировки передаётся пулу после COMMIT', async () => {
  const error = new Error('unlock failed');
  const { pool, calls } = fixture({ [unlockSession]: error });
  assert.equal(await buyerTransaction(pool, buyer, () => 'saved', { lockCart: true, serializable: true }), 'saved');
  assert.deepEqual(calls, [...start, [lockSession, [buyer]], [serializable], [setBuyer, [buyer]],
    ['COMMIT'], [unlockSession, [buyer]], ['release', error]]);
});
