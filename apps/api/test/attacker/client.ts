import http from 'node:http';

export type Res<T = unknown> = {
  readonly status: number;
  readonly body: T;
  readonly headers: http.IncomingHttpHeaders;
  readonly setCookie: readonly string[];
  readonly ms: number;
};

export type RequestOptions = {
  readonly body?: unknown;
  /** Send this exact string as the body instead of JSON-encoding `body`. */
  readonly rawBody?: string | Buffer;
  readonly headers?: Readonly<Record<string, string>>;
  readonly token?: string;
};

export type Client = {
  readonly baseUrl: string;
  readonly request: <T = unknown>(method: string, path: string, opts?: RequestOptions) => Promise<Res<T>>;
  readonly get: <T = unknown>(path: string, opts?: RequestOptions) => Promise<Res<T>>;
  readonly post: <T = unknown>(path: string, body?: unknown, opts?: RequestOptions) => Promise<Res<T>>;
  readonly put: <T = unknown>(path: string, body?: unknown, opts?: RequestOptions) => Promise<Res<T>>;
  readonly patch: <T = unknown>(path: string, body?: unknown, opts?: RequestOptions) => Promise<Res<T>>;
  readonly del: <T = unknown>(path: string, opts?: RequestOptions) => Promise<Res<T>>;
  /** A copy of this client that authenticates with `token` (same source ip, same cookie jar). */
  readonly as: (token: string | undefined) => Client;
  readonly cookies: Map<string, string>;
};

/**
 * A real HTTP client. `ip` binds the source address (any 127.x.y.z is loopback on Linux), so a test
 * can be several different machines at once.
 */
export const createClient = (baseUrl: string, opts: { ip?: string; token?: string; cookies?: Map<string, string> } = {}): Client => {
  const url = new URL(baseUrl);
  const cookies = opts.cookies ?? new Map<string, string>();

  const request = <T = unknown>(method: string, path: string, o: RequestOptions = {}): Promise<Res<T>> =>
    new Promise((resolve, reject) => {
      const payload = o.rawBody !== undefined ? o.rawBody : o.body !== undefined ? JSON.stringify(o.body) : undefined;
      const headers: Record<string, string> = { ...(o.headers ?? {}) };
      const token = o.token ?? opts.token;
      if (token) headers.authorization = `Bearer ${token}`;
      if (payload !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
      if (payload !== undefined) headers['content-length'] = String(Buffer.byteLength(payload));
      if (cookies.size > 0 && !headers.cookie) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      const started = Date.now();
      const req = http.request(
        { host: url.hostname, port: url.port, path, method, headers, ...(opts.ip ? { localAddress: opts.ip } : {}) },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const setCookie = res.headers['set-cookie'] ?? [];
            for (const c of setCookie) {
              const [pair = ''] = c.split(';');
              const eq = pair.indexOf('=');
              if (eq > 0) {
                const name = pair.slice(0, eq);
                const value = pair.slice(eq + 1);
                if (value === '' || /expires=thu, 01 jan 1970/i.test(c)) cookies.delete(name);
                else cookies.set(name, value);
              }
            }
            let body: unknown = text;
            try {
              body = text === '' ? undefined : JSON.parse(text);
            } catch {
              // keep the raw text: some responses (HTML docs) are not JSON
            }
            resolve({ status: res.statusCode ?? 0, body: body as T, headers: res.headers, setCookie, ms: Date.now() - started });
          });
        },
      );
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  const self: Client = {
    baseUrl,
    request,
    get: (path, o) => request('GET', path, o),
    post: (path, body, o) => request('POST', path, { ...o, ...(body !== undefined ? { body } : {}) }),
    put: (path, body, o) => request('PUT', path, { ...o, ...(body !== undefined ? { body } : {}) }),
    patch: (path, body, o) => request('PATCH', path, { ...o, ...(body !== undefined ? { body } : {}) }),
    del: (path, o) => request('DELETE', path, o),
    as: (token) => createClient(baseUrl, { ip: opts.ip, cookies, ...(token ? { token } : {}) } as { ip?: string; token?: string; cookies?: Map<string, string> }),
    cookies,
  };
  return self;
};
