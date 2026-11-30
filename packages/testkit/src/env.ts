import { z } from 'zod';

const schema = z.object({
  TEST_DATABASE_ADMIN_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  REDIS_CHAOS_URL: z.string().url().optional(),
  MAILPIT_API_URL: z.string().url().default('http://localhost:8025'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  TEST_RUN_ID: z.string().regex(/^[a-z0-9]+$/).optional(),
  STRESS_ITERATIONS: z.coerce.number().int().positive().default(3),
});

export type TestkitEnv = Readonly<z.infer<typeof schema>>;

export const loadTestkitEnv = (source: Readonly<Record<string, string | undefined>> = process.env): TestkitEnv => {
  const parsed = schema.safeParse(source);
  if (!parsed.success) throw new Error(`Invalid test environment:\n${z.prettifyError(parsed.error)}`);
  return Object.freeze(parsed.data);
};
