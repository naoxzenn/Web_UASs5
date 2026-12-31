import type { EnvConfig } from './env.validation.js';

export interface AppConfiguration {
  nodeEnv: EnvConfig['NODE_ENV'];
  port: number;
  frontendUrl: string;
  apiPrefix: string;
  databaseUrl?: string;
  jwt: {
    secret: string;
    expiresIn: string;
    refreshSecret: string;
    refreshExpiresIn: string;
  };
  google: {
    clientId?: string;
    clientSecret?: string;
  };
  xendit: {
    secretKey?: string;
    webhookToken?: string;
  };
  resend: {
    apiKey?: string;
    mailFrom: string;
  };
  cloudinary: {
    cloudName?: string;
    apiKey?: string;
    apiSecret?: string;
  };
  turnstile: {
    secretKey?: string;
    enforce: boolean;
    allowedHostnames: string[];
  };
}

export function buildConfiguration(): AppConfiguration {
  const nodeEnv =
    (process.env.NODE_ENV as EnvConfig['NODE_ENV'] | undefined) ?? 'development';

  return {
    nodeEnv,
    port: Number(process.env.PORT ?? 8000),
    frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3000',
    apiPrefix: process.env.API_PREFIX ?? 'api/v1',
    databaseUrl: process.env.DATABASE_URL,
    jwt: {
      secret:
        process.env.JWT_SECRET ??
        (nodeEnv === 'production' ? '' : 'dev-only-jwt-secret-change-in-prod'),
      expiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
      refreshSecret:
        process.env.JWT_REFRESH_SECRET ??
        (nodeEnv === 'production'
          ? ''
          : 'dev-only-refresh-secret-change-in-prod'),
      refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
    },
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    },
    xendit: {
      secretKey: process.env.XENDIT_SECRET_KEY,
      webhookToken: process.env.XENDIT_WEBHOOK_TOKEN,
    },
    resend: {
      apiKey: process.env.RESEND_API_KEY,
      mailFrom:
        process.env.MAIL_FROM ??
        'Voyage de Bloom <noreply@voyagedebloom.com>',
    },
    cloudinary: {
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      apiKey: process.env.CLOUDINARY_API_KEY,
      apiSecret: process.env.CLOUDINARY_API_SECRET,
    },
    turnstile: {
      secretKey: process.env.TURNSTILE_SECRET_KEY,
      enforce: process.env.TURNSTILE_ENFORCE === 'true',
      allowedHostnames: (process.env.TURNSTILE_ALLOWED_HOSTNAMES ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0),
    },
  };
}
