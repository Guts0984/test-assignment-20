import { describe, expect, it } from 'vitest';
import { withPathParameters } from './openapi-path-params';

describe('withPathParameters', () => {
  const doc = {
    paths: {
      '/api/pages/{id}/files/{fileId}/link': { post: { responses: {} } },
      '/api/public/{token}': { get: { responses: {} } },
      '/api/admin/failed-jobs/{id}/retry': { post: { parameters: [], responses: {} } },
      '/api/teams': { get: { responses: {} } },
    },
  };

  it('declares every path template as a required path parameter with the right type', () => {
    const out = withPathParameters(doc).paths as Record<string, Record<string, { parameters?: unknown[] }>>;
    expect(out['/api/pages/{id}/files/{fileId}/link']?.post?.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'fileId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
    ]);
    expect(out['/api/public/{token}']?.get?.parameters).toEqual([{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }]);
    expect(out['/api/admin/failed-jobs/{id}/retry']?.post?.parameters).toEqual([{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }]);
    expect(out['/api/teams']?.get?.parameters).toEqual([]);
  });

  it('does not duplicate a parameter that is already declared, and does not mutate its input', () => {
    const declared = { paths: { '/x/{id}': { get: { parameters: [{ name: 'id', in: 'path' }] } } } };
    const out = withPathParameters(declared).paths as Record<string, Record<string, { parameters: unknown[] }>>;
    expect(out['/x/{id}']?.get?.parameters).toHaveLength(1);
    expect(declared.paths['/x/{id}'].get.parameters).toHaveLength(1);
  });
});
