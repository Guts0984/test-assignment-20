import pg from 'pg';

export type CommitListener = { readonly stop: () => Promise<void> };

/**
 * Listens for Postgres `doc_committed` notifications, which every commit sends independently of
 * Redis. Each copy uses them to tell its own clients how far a document has been committed, so a
 * broadcast lost with Redis is noticed and repaired from the database.
 */
export const startCommitListener = (opts: { connectionString: string; onCommitted: (docId: string, seq: number) => void }): CommitListener => {
  let client: pg.Client | undefined;
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;

  const connect = async (): Promise<void> => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: opts.connectionString });
    c.on('notification', (n) => {
      const [docId, seq] = (n.payload ?? '').split(':');
      if (docId && seq && Number.isInteger(Number(seq))) opts.onCommitted(docId, Number(seq));
    });
    const reconnect = (): void => {
      if (stopped) return;
      client = undefined;
      retry = setTimeout(() => void connect(), 500);
      retry.unref();
    };
    c.on('error', reconnect);
    c.on('end', reconnect);
    try {
      await c.connect();
      await c.query('LISTEN doc_committed');
      client = c;
    } catch {
      await c.end().catch(() => undefined);
      reconnect();
    }
  };
  void connect();

  return {
    stop: async () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      await client?.end().catch(() => undefined);
    },
  };
};
