import { hash, verify } from '@node-rs/argon2';

export type PasswordHasher = {
  readonly hash: (password: string) => Promise<string>;
  readonly verify: (stored: string, password: string) => Promise<boolean>;
  /** Spends the same time as a real check, so an unknown account is indistinguishable from a wrong password. */
  readonly verifyDummy: (password: string) => Promise<false>;
};

export const createPasswordHasher = (opts: { memoryKib: number }): PasswordHasher => {
  const params = { memoryCost: opts.memoryKib, timeCost: 2, parallelism: 1 }; // argon2id is the library default
  let dummy: Promise<string> | undefined;
  const dummyHash = (): Promise<string> => (dummy ??= hash('timing-equalisation-placeholder', params));
  return {
    hash: (password) => hash(password, params),
    verify: async (stored, password) => {
      try {
        return await verify(stored, password);
      } catch {
        return false;
      }
    },
    verifyDummy: async (password) => {
      await verify(await dummyHash(), password).catch(() => false);
      return false;
    },
  };
};
