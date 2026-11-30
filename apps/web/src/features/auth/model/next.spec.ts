import { describe, expect, it } from 'vitest';
import { safeNext, withNext } from './next';

describe('where to go after signing in', () => {
  it('accepts a path of this site and refuses everything that leads elsewhere', () => {
    expect(safeNext('/pages/1?panel=history')).toBe('/pages/1?panel=history');
    for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', 'javascript:alert(1)', '', null, undefined]) expect(safeNext(bad)).toBe('/');
  });

  it('is carried between the sign-in and sign-up forms', () => {
    expect(withNext('/register', '/invitations/accept?token=a')).toBe('/register?next=%2Finvitations%2Faccept%3Ftoken%3Da');
    expect(withNext('/register', '/')).toBe('/register');
  });
});
