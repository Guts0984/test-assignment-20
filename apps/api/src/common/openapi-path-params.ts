type Param = { name: string; in: 'path'; required: true; schema: { type: string; format?: string } };
type Operation = { parameters?: { name: string; in: string }[] } & Record<string, unknown>;
type Paths = Record<string, Record<string, unknown>>;

const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);

/** `{id}`, `{teamId}`, ... are ids (uuid); `{token}` is opaque. The one numeric id is a failed job's. */
const paramFor = (name: string, path: string): Param => {
  const numeric = path.includes('/admin/failed-jobs/') && name === 'id';
  const isId = /id$/i.test(name) && !numeric;
  return { name, in: 'path', required: true, schema: numeric ? { type: 'integer' } : isId ? { type: 'string', format: 'uuid' } : { type: 'string' } };
};

/**
 * Nest cannot see the type of a path parameter validated by a zod pipe, so the generated document would
 * omit it and the generated client could not take it. Every `{name}` in a path is declared here.
 */
export const withPathParameters = <T extends { paths?: object }>(doc: T): T => {
  const paths = Object.fromEntries(
    Object.entries((doc.paths ?? {}) as Paths).map(([path, item]) => {
      const names = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1] ?? '');
      const next = Object.fromEntries(
        Object.entries(item).map(([method, op]) => {
          if (!METHODS.has(method) || typeof op !== 'object' || op === null) return [method, op];
          const o = op as Operation;
          const have = new Set((o.parameters ?? []).filter((p) => p.in === 'path').map((p) => p.name));
          const added = names.filter((n) => !have.has(n)).map((n) => paramFor(n, path));
          return [method, { ...o, parameters: [...added, ...(o.parameters ?? [])] }];
        }),
      );
      return [path, next];
    }),
  );
  return { ...doc, paths };
};
