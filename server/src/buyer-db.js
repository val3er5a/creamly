const cartKey = "hashtextextended('creamly.cart:' || $1, 0)";

export async function buyerTransaction(pool, buyer, run, { lockCart = false, serializable = false } = {}) {
  const client = await pool.connect();
  let releaseError;
  const sessionLock = lockCart && serializable;
  try {
    // Secure the cart before taking a SERIALIZABLE snapshot.
    if (sessionLock) await client.query('SELECT pg_advisory_lock(' + cartKey + ')', [buyer]);
    await client.query(serializable ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN ISOLATION LEVEL READ COMMITTED');
    await client.query("SELECT set_config('creamly.user_id', $1, true)", [buyer]);
    if (lockCart && !sessionLock) await client.query('SELECT pg_advisory_xact_lock(' + cartKey + ')', [buyer]);
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    if (sessionLock && !releaseError) {
      try {
        await client.query('SELECT pg_advisory_unlock(' + cartKey + ')', [buyer]);
      } catch (error) {
        releaseError = error;
      }
    }
    client.release(releaseError);
  }
}
