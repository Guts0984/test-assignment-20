import createClient from 'openapi-fetch';
import { errorResponseSchema, type ErrorResponse } from '@docs/shared/errors/error-response';
import type { paths } from './generated/schema';
import { refreshSession } from './refresh';
import { getAccessToken } from './session-token';

const withToken = (request: Request): Request => {
  const token = getAccessToken();
  if (token) request.headers.set('authorization', `Bearer ${token}`);
  return request;
};

/** Sends a request and, if the access token turned out to be expired, refreshes it and sends the same request once more. */
export const authFetch = async (request: Request): Promise<Response> => {
  const again = request.clone(); // the body of a sent request cannot be read again
  const response = await fetch(withToken(request));
  if (response.status !== 401 || request.url.includes('/auth/')) return response;
  return (await refreshSession()) === 'ok' ? fetch(withToken(again)) : response;
};


export const api = createClient<paths>({ baseUrl: '', credentials: 'include', fetch: authFetch });

/** The server's one error shape, or a generic one when the response was not from us (a proxy page, a dropped connection). */
export const toApiError = (e: unknown): ErrorResponse['error'] => {
  const parsed = errorResponseSchema.safeParse(e);
  return parsed.success ? parsed.data.error : { code: 'INTERNAL', message: 'Something went wrong. Try again.', status: 500 };
};

export type ApiFailure = Error & { readonly apiError: ErrorResponse['error'] };

/** Plain error values (no classes outside Nest): the failure carries the server's code, status and field details. */
export const apiFailure = (e: ErrorResponse['error']): ApiFailure => Object.assign(new Error(e.message), { apiError: e });

const isApiFailure = (e: unknown): e is ApiFailure => typeof e === 'object' && e !== null && 'apiError' in e;

export const failureOf = (e: unknown): ErrorResponse['error'] => (isApiFailure(e) ? e.apiError : toApiError(e));

/** The server never answered (no network, or only a proxy error page): nothing is known about the request. */
export const isUnreachable = (e: unknown): boolean => !isApiFailure(e) || e.apiError.code === 'INTERNAL';

/** Unwraps an openapi-fetch result: data, or a thrown failure (TanStack Query turns throws into error state). */
export const must = <T>(r: { data?: T; error?: unknown; response: Response }): T => {
  if (r.response.ok) return r.data as T;
  throw apiFailure(toApiError(r.error));
};
