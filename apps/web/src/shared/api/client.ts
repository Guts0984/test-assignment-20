import createClient, { type Middleware } from 'openapi-fetch';
import { errorResponseSchema, type ErrorResponse } from '@docs/shared/errors/error-response';
import { publicEnv } from '../config/public-env';
import type { paths } from './generated/schema';
import { getAccessToken, setAccessToken } from './session-token';

let refreshing: Promise<boolean> | undefined;

/** One refresh at a time: parallel 401s share the same rotation, so the token family is not burned by a race. */
export const refreshSession = (): Promise<boolean> => {
  refreshing ??= fetch(`${publicEnv.NEXT_PUBLIC_API_URL}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { accept: 'application/json' } })
    .then(async (res) => {
      if (!res.ok) return false;
      const body = (await res.json()) as { accessToken?: unknown };
      if (typeof body.accessToken !== 'string') return false;
      setAccessToken(body.accessToken);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = undefined;
    });
  return refreshing;
};

const auth: Middleware = {
  onRequest: ({ request }) => {
    const token = getAccessToken();
    if (token) request.headers.set('authorization', `Bearer ${token}`);
    return request;
  },
};

const retryOnce: Middleware = {
  onResponse: async ({ request, response }) => {
    if (response.status !== 401 || request.url.includes('/auth/')) return undefined;
    if (!(await refreshSession())) return undefined;
    const retry = new Request(request.clone());
    retry.headers.set('authorization', `Bearer ${getAccessToken() ?? ''}`);
    return fetch(retry);
  },
};

export const api = createClient<paths>({ baseUrl: '', credentials: 'include' });
api.use(auth, retryOnce);

/** The server's one error shape, or a generic one when the response was not from us (a proxy page, a dropped connection). */
export const toApiError = (e: unknown): ErrorResponse['error'] => {
  const parsed = errorResponseSchema.safeParse(e);
  return parsed.success ? parsed.data.error : { code: 'INTERNAL', message: 'Something went wrong. Try again.', status: 500 };
};

export type ApiFailure = Error & { readonly apiError: ErrorResponse['error'] };

/** Plain error values (no classes outside Nest): the failure carries the server's code, status and field details. */
export const apiFailure = (e: ErrorResponse['error']): ApiFailure => Object.assign(new Error(e.message), { apiError: e });

export const failureOf = (e: unknown): ErrorResponse['error'] =>
  typeof e === 'object' && e !== null && 'apiError' in e ? (e as ApiFailure).apiError : { code: 'INTERNAL', message: 'Something went wrong. Try again.', status: 500 };

/** Unwraps an openapi-fetch result: data, or a thrown ApiFailure (TanStack Query turns throws into error state). */
export const must = <T>(r: { data?: T; error?: unknown; response: Response }): T => {
  if (r.error !== undefined || r.data === undefined) {
    if (r.response.status === 204 || (r.error === undefined && r.response.ok)) return undefined as T;
    throw apiFailure(toApiError(r.error));
  }
  return r.data;
};
