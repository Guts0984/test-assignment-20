import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ackSchema, joinSchema, updateSchema } from './events';

const U = '11111111-1111-4111-8111-111111111111';

describe('socket protocol schemas', () => {
  it('turns Buffer, Uint8Array and ArrayBuffer payloads into a Uint8Array', () => {
    for (const payload of [Buffer.from([1, 2]), new Uint8Array([1, 2]), new Uint8Array([1, 2]).buffer]) {
      const r = updateSchema.safeParse({ docId: U, clientUpdateId: U, update: payload });
      expect(r.success && Array.from(r.data.update)).toEqual([1, 2]);
    }
  });

  it('rejects strings, numbers and plain arrays as binary updates', () => {
    for (const bad of ['abc', 5, [1, 2], { length: 2 }, null]) {
      expect(updateSchema.safeParse({ docId: U, clientUpdateId: U, update: bad }).success).toBe(false);
    }
  });

  it('rejects malformed ids, negative or fractional seqs', () => {
    expect(joinSchema.safeParse({ docId: 'x', tabId: U, lastSeq: 0 }).success).toBe(false);
    expect(joinSchema.safeParse({ docId: U, tabId: U, lastSeq: -1 }).success).toBe(false);
    expect(joinSchema.safeParse({ docId: U, tabId: U, lastSeq: 1.5 }).success).toBe(false);
    expect(joinSchema.safeParse({ docId: U, tabId: U, lastSeq: 3 }).success).toBe(true);
  });

  it('never throws on arbitrary input', () => {
    fc.assert(fc.property(fc.anything(), (x) => {
      expect(() => joinSchema.safeParse(x)).not.toThrow();
      expect(() => updateSchema.safeParse(x)).not.toThrow();
      expect(() => ackSchema.safeParse(x)).not.toThrow();
    }));
  });

  it('an ack is exactly one of acked, rejected or retry', () => {
    expect(ackSchema.safeParse({ status: 'acked', clientUpdateId: U, seq: 4, duplicate: false }).success).toBe(true);
    expect(ackSchema.safeParse({ status: 'rejected', clientUpdateId: U, code: 'SECTION_PROTECTED', message: 'no', placeholder: true }).success).toBe(true);
    expect(ackSchema.safeParse({ status: 'acked', clientUpdateId: U }).success).toBe(false);
    expect(ackSchema.safeParse({ status: 'maybe', clientUpdateId: U }).success).toBe(false);
  });
});
