import pg from 'pg';

export type CommitListener = { readonly stop: () => Promise<void> };

export type ChannelHandlers = Readonly<Record<string, (payload: string) => void>>;

/**
 * Listens to Postgres notifications, which every commit sends independently of Redis. `doc_committed`
 * lets each copy tell its own clients how far a document has been committed (so a broadcast lost with
 * Redis is noticed and repaired from the database); `notification` pushes new in-app notifications;
 * `test_clock` follows the shared test clock. Reconnects by itself.
 */
export const startNotifyListener = (opts: { connectionString: string; handlers: ChannelHandlers }): CommitListener => {
  let client: pg.Client | undefined;
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;

  const connect = async (): Promise<void> => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: opts.connectionString });
    c.on('notification', (n) => opts.handlers[n.channel]?.(n.payload ?? ''));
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
      for (const channel of Object.keys(opts.handlers)) await c.query(`LISTEN ${channel}`);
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
