import pg from 'pg';

/**
 * Connections of one api copy or worker.
 * - A process that freezes (docker pause, SIGSTOP, a long stall) inside a transaction would hold its row locks, such as the
 *   lease row, for as long as it is frozen, and no other copy could take the document over. Postgres ends such a session
 *   itself after `idleTxTimeoutMs`: the locks are released and whatever that transaction had started can never commit.
 * - A connection cut by the database is an event to survive, not a crash: the next query gets a fresh connection.
 */
export const createPool = (o: { connectionString: string; max: number; idleTxTimeoutMs: number }): pg.Pool => {
  const pool = new pg.Pool({ connectionString: o.connectionString, max: o.max, idle_in_transaction_session_timeout: o.idleTxTimeoutMs });
  pool.on('error', () => undefined); // an idle connection was cut; the pool has already dropped it
  pool.on('connect', (client) => client.on('error', () => undefined)); // a connection in use was cut: its query rejects
  return pool;
};
