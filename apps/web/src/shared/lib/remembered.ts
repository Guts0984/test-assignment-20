import type { ZodType } from 'zod';

/** Small values kept on this device so the app can open without a network. Never secrets: no token is ever stored here. */
export const remember = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage is unavailable: the app works, it just cannot open offline
  }
};

export const recall = <T>(key: string, schema: ZodType<T>): T | undefined => {
  try {
    const parsed = schema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

export const forget = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {
    // nothing was kept
  }
};
