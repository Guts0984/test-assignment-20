/** Polls `fn` until it returns a defined, non-false value or the timeout passes. Tests never sleep. */
export const waitFor = async <T>(
  fn: () => Promise<T | undefined | false> | T | undefined | false,
  opts: { timeoutMs?: number; intervalMs?: number; what?: string } = {},
): Promise<T> => {
  const timeout = opts.timeoutMs ?? 10_000;
  const interval = opts.intervalMs ?? 10;
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() - start > timeout) throw new Error(`Timed out after ${timeout} ms waiting for ${opts.what ?? 'condition'}`);
    await new Promise((r) => setTimeout(r, interval));
  }
};
