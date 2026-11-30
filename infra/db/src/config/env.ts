import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  SEED_SIZE: z.enum(['none', 'small', 'full']).default('full'),
  SEED_PASSWORD: z.string().min(10).default('DemoPass123!'),
  SERVICE_ADMIN_EMAILS: z.string().default('admin@example.test'),
});

export type DbEnv = Readonly<z.infer<typeof schema>>;

export const parseDbEnv = (source: Readonly<Record<string, string | undefined>>) => schema.safeParse(source);

export const loadDbEnv = (): DbEnv => {
  const parsed = parseDbEnv(process.env);
  if (!parsed.success) {
    process.stderr.write(`Invalid db environment:\n${z.prettifyError(parsed.error)}\n`);
    process.exit(1);
  }
  return Object.freeze(parsed.data);
};
