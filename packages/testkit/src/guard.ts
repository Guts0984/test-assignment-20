/** Refuses to run against anything that is not an isolated test resource (CLAUDE.md, Testing). */
export const TEST_DB_PREFIX = 'app_test_';
export const TEST_REDIS_PREFIX = 'test:';

export const databaseNameOf = (url: string): string => {
  const name = new URL(url).pathname.replace(/^\//, '');
  return decodeURIComponent(name);
};

export const assertTestDatabase = (url: string): void => {
  const name = databaseNameOf(url);
  if (!name.startsWith(TEST_DB_PREFIX)) {
    throw new Error(`Refusing to run tests against database "${name}": name must start with "${TEST_DB_PREFIX}"`);
  }
};

export const assertTestRedisPrefix = (prefix: string): void => {
  if (!prefix.startsWith(TEST_REDIS_PREFIX)) {
    throw new Error(`Refusing to run tests with Redis prefix "${prefix}": must start with "${TEST_REDIS_PREFIX}"`);
  }
};
