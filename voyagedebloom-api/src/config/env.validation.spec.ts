import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.validation.js';

describe('validateEnv', () => {
  it('accepts valid development MySQL config with voyage_app user', () => {
    const result = validateEnv({
      NODE_ENV: 'development',
      PORT: '8000',
      DATABASE_URL:
        'mysql://voyage_app:secret@localhost:3306/voyage_de_bloom',
    });

    expect(result.NODE_ENV).toBe('development');
    expect(result.PORT).toBe(8000);
  });

  it('accepts Docker service hostname mysql in DATABASE_URL', () => {
    const result = validateEnv({
      NODE_ENV: 'development',
      DATABASE_URL: 'mysql://voyage_app:secret@mysql:3306/voyage_de_bloom',
    });

    expect(result.DATABASE_URL).toContain('@mysql:3306/voyage_de_bloom');
  });

  it('rejects DATABASE_URL using MySQL root user', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'development',
        DATABASE_URL: 'mysql://root:secret@localhost:3306/voyage_de_bloom',
      }),
    ).toThrow(/voyage_app/);
  });

  it('rejects non-MySQL DATABASE_URL schemes', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'development',
        DATABASE_URL:
          'postgresql://voyage_app:secret@localhost:5432/voyage_de_bloom',
      }),
    ).toThrow(/mysql:\/\//);
  });

  it('requires DATABASE_URL and JWT secrets in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
      }),
    ).toThrow(/Missing required production environment variables/);
  });
});
