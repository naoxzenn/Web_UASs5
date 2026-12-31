import { z } from 'zod';

const emptyToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    schema,
  );

export const envSchema = z.object({
  NODE_ENV: emptyToUndefined(
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  PORT: emptyToUndefined(z.coerce.number().int().positive().default(8000)),
  FRONTEND_URL: emptyToUndefined(
    z.string().url().default('http://localhost:3000'),
  ),
  API_PREFIX: emptyToUndefined(z.string().default('api/v1')),

  DATABASE_URL: emptyToUndefined(z.string().optional()),

  JWT_SECRET: emptyToUndefined(z.string().min(16).optional()),
  JWT_EXPIRES_IN: emptyToUndefined(z.string().default('15m')),
  JWT_REFRESH_SECRET: emptyToUndefined(z.string().min(16).optional()),
  JWT_REFRESH_EXPIRES_IN: emptyToUndefined(z.string().default('7d')),

  GOOGLE_CLIENT_ID: emptyToUndefined(z.string().optional()),
  GOOGLE_CLIENT_SECRET: emptyToUndefined(z.string().optional()),

  XENDIT_SECRET_KEY: emptyToUndefined(z.string().optional()),
  XENDIT_WEBHOOK_TOKEN: emptyToUndefined(z.string().optional()),

  RESEND_API_KEY: emptyToUndefined(z.string().optional()),
  MAIL_FROM: emptyToUndefined(
    z.string().default('Voyage de Bloom <noreply@voyagedebloom.com>'),
  ),

  CLOUDINARY_CLOUD_NAME: emptyToUndefined(z.string().optional()),
  CLOUDINARY_API_KEY: emptyToUndefined(z.string().optional()),
  CLOUDINARY_API_SECRET: emptyToUndefined(z.string().optional()),

  TURNSTILE_SECRET_KEY: emptyToUndefined(z.string().optional()),
  TURNSTILE_ENFORCE: emptyToUndefined(
    z
      .enum(['true', 'false'])
      .default('false')
      .transform((val) => val === 'true'),
  ),
  TURNSTILE_ALLOWED_HOSTNAMES: emptyToUndefined(z.string().optional()),

  OBSERVE_APP_KEY: emptyToUndefined(z.string().optional()),
  OBSERVE_APP_SECRET: emptyToUndefined(z.string().optional()),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Environment validation failed: ${formatted}`);
  }

  const data = parsed.data;

  if (data.DATABASE_URL) {
    if (!/^mysql:\/\//i.test(data.DATABASE_URL)) {
      throw new Error(
        'DATABASE_URL must use the mysql:// scheme for MySQL 8.4 LTS',
      );
    }
    if (/^mysql:\/\/root[:@]/i.test(data.DATABASE_URL)) {
      throw new Error(
        'DATABASE_URL must not use the MySQL superuser "root"; use the application user "voyage_app"',
      );
    }
  }

  if (data.TURNSTILE_ENFORCE && !data.TURNSTILE_SECRET_KEY) {
    throw new Error(
      'TURNSTILE_SECRET_KEY is required when TURNSTILE_ENFORCE=true',
    );
  }

  if (data.NODE_ENV === 'production') {
    const requiredInProd: Array<keyof EnvConfig> = [
      'DATABASE_URL',
      'JWT_SECRET',
      'JWT_REFRESH_SECRET',
    ];
    const missing = requiredInProd.filter((key) => !data[key]);
    if (missing.length > 0) {
      throw new Error(
        `Missing required production environment variables: ${missing.join(', ')}`,
      );
    }
  }

  return data;
}
