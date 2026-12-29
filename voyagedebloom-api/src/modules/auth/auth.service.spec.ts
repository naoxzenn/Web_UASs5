import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserRole, UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { MailService } from '../mail/mail.service.js';
import { AuthService } from './auth.service.js';

function createConfigService(googleClientId?: string) {
  return {
    get: vi.fn((key: string) => {
      if (key === 'jwt.secret') return 'access-secret-key-min-16-chars';
      if (key === 'jwt.expiresIn') return '15m';
      if (key === 'jwt.refreshSecret') return 'refresh-secret-key-min-16-chars';
      if (key === 'jwt.refreshExpiresIn') return '7d';
      if (key === 'google.clientId') return googleClientId;
      return undefined;
    }),
  } as unknown as ConfigService;
}

describe('AuthService', () => {
  const jwtService = new JwtService({});

  const createMocks = (googleClientId?: string) => {
    const sendEmailVerification = vi.fn().mockResolvedValue({ sent: true });
    const sendPasswordReset = vi.fn().mockResolvedValue({ sent: true });
    const sendWelcomeEmail = vi.fn().mockResolvedValue({ sent: true });
    const mailService = {
      sendEmailVerification,
      sendPasswordReset,
      sendWelcomeEmail,
    } as unknown as MailService;

    const auditService = {
      log: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;

    const txUserCreate = vi.fn();
    const txUserUpdate = vi.fn();
    const txEvtCreate = vi.fn();
    const txEvtUpdate = vi.fn();
    const txPrtUpdate = vi.fn();
    const txRtUpdateMany = vi.fn();

    const tx = {
      user: { create: txUserCreate, update: txUserUpdate },
      emailVerificationToken: { create: txEvtCreate, update: txEvtUpdate },
      passwordResetToken: { update: txPrtUpdate },
      refreshToken: { updateMany: txRtUpdateMany },
      oAuthIdentity: { create: vi.fn() },
    };

    const userFindUnique = vi.fn();
    const userUpdate = vi.fn();
    const rtCreate = vi.fn().mockResolvedValue({ id: 'rt-1' });
    const rtFindUnique = vi.fn();
    const rtUpdate = vi.fn();
    const rtUpdateMany = vi.fn();
    const evtFindUnique = vi.fn();
    const prtFindUnique = vi.fn();
    const prtCreate = vi.fn();
    const oauthFindUnique = vi.fn();
    const oauthCreate = vi.fn();

    const prisma = {
      user: { findUnique: userFindUnique, update: userUpdate },
      refreshToken: {
        create: rtCreate,
        findUnique: rtFindUnique,
        update: rtUpdate,
        updateMany: rtUpdateMany,
      },
      emailVerificationToken: { findUnique: evtFindUnique },
      passwordResetToken: { findUnique: prtFindUnique, create: prtCreate },
      oAuthIdentity: { findUnique: oauthFindUnique, create: oauthCreate },
      $transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
    } as unknown as PrismaService;

    const service = new AuthService(
      prisma,
      jwtService,
      createConfigService(googleClientId),
      mailService,
      auditService,
    );

    return {
      service,
      mocks: {
        sendEmailVerification,
        sendPasswordReset,
        sendWelcomeEmail,
        txUserCreate,
        txUserUpdate,
        txRtUpdateMany,
        userFindUnique,
        rtFindUnique,
        rtUpdate,
        rtUpdateMany,
        evtFindUnique,
        prtFindUnique,
        oauthFindUnique,
      },
    };
  };

  it('registers a new customer with Argon2id hash and sends verification email', async () => {
    const { service, mocks } = createMocks();
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.txUserCreate.mockResolvedValue({
      id: 'u-1',
      email: 'ayu@example.com',
      fullName: 'Ayu Lestari',
      role: UserRole.CUSTOMER,
      status: UserStatus.PENDING_VERIFICATION,
      emailVerifiedAt: null,
    });

    const result = await service.register({
      email: 'Ayu@example.com',
      password: 'StrongPassword123!',
      fullName: 'Ayu Lestari',
    });

    expect(result.user.email).toBe('ayu@example.com');
    expect(result.user.role).toBe(UserRole.CUSTOMER);
    expect(result.user.status).toBe(UserStatus.PENDING_VERIFICATION);
    expect(result.tokens).toBeNull();
    expect(result.requiresEmailVerification).toBe(true);
    expect(mocks.sendEmailVerification).toHaveBeenCalledTimes(1);
    const createdArgs = mocks.txUserCreate.mock.calls[0][0] as {
      data: { passwordHash: string };
    };
    expect(createdArgs.data.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('rejects duplicate email registration', async () => {
    const { service, mocks } = createMocks();
    mocks.userFindUnique.mockResolvedValue({ id: 'u-1' });

    await expect(
      service.register({
        email: 'ayu@example.com',
        password: 'StrongPassword123!',
        fullName: 'Ayu Lestari',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('logs in with valid credentials and rejects invalid password or suspended user', async () => {
    const { service, mocks } = createMocks();
    const hash = await argon2.hash('CorrectPass123!', { type: argon2.argon2id });

    mocks.userFindUnique.mockResolvedValue({
      id: 'u-1',
      email: 'ayu@example.com',
      fullName: 'Ayu',
      passwordHash: hash,
      role: UserRole.CUSTOMER,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
      partner: null,
    });

    const res = await service.login({
      email: 'ayu@example.com',
      password: 'CorrectPass123!',
    });
    expect(res.tokens.accessToken).toBeTruthy();

    await expect(
      service.login({ email: 'ayu@example.com', password: 'WrongPassword' }),
    ).rejects.toThrow(UnauthorizedException);

    mocks.userFindUnique.mockResolvedValue({
      id: 'u-1',
      email: 'ayu@example.com',
      passwordHash: hash,
      role: UserRole.CUSTOMER,
      status: UserStatus.PENDING_VERIFICATION,
      partner: null,
    });

    await expect(
      service.login({ email: 'ayu@example.com', password: 'CorrectPass123!' }),
    ).rejects.toThrow(ForbiddenException);

    mocks.userFindUnique.mockResolvedValue({
      id: 'u-1',
      email: 'ayu@example.com',
      passwordHash: hash,
      role: UserRole.CUSTOMER,
      status: UserStatus.SUSPENDED,
      partner: null,
    });

    await expect(
      service.login({ email: 'ayu@example.com', password: 'CorrectPass123!' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rotates refresh token using refreshSecret and revokes all sessions on reuse', async () => {
    const { service, mocks } = createMocks();
    const validRefresh = await jwtService.signAsync(
      { sub: 'u-1', jti: 'jti-1', type: 'refresh' },
      { secret: 'refresh-secret-key-min-16-chars', expiresIn: '7d' },
    );

    mocks.rtFindUnique.mockResolvedValue({
      id: 'rt-1',
      userId: 'u-1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'u-1',
        email: 'ayu@example.com',
        fullName: 'Ayu',
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        partner: null,
      },
    });

    const rotated = await service.refreshTokens({ refreshToken: validRefresh });
    expect(rotated.tokens.accessToken).toBeTruthy();
    expect(mocks.rtUpdate).toHaveBeenCalledWith({
      where: { id: 'rt-1' },
      data: { revokedAt: expect.any(Date) },
    });

    // Simulate token reuse (revokedAt is non-null)
    mocks.rtFindUnique.mockResolvedValue({
      id: 'rt-1',
      userId: 'u-1',
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'u-1', status: UserStatus.ACTIVE },
    });

    await expect(
      service.refreshTokens({ refreshToken: validRefresh }),
    ).rejects.toThrow(UnauthorizedException);
    expect(mocks.rtUpdateMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('revokes refresh token on logout', async () => {
    const { service, mocks } = createMocks();
    const res = await service.logout('some-refresh-token', 'u-1');
    expect(res).toEqual({ loggedOut: true });
    expect(mocks.rtUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('verifies email, activates user, and sends welcome email', async () => {
    const { service, mocks } = createMocks();
    mocks.evtFindUnique.mockResolvedValue({
      id: 'evt-1',
      userId: 'u-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'u-1',
        email: 'ayu@example.com',
        fullName: 'Ayu',
        status: UserStatus.PENDING_VERIFICATION,
      },
    });

    const res = await service.verifyEmail({ token: 'plain-token' });
    expect(res).toEqual({ verified: true });
    expect(mocks.txUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: UserStatus.ACTIVE }),
      }),
    );
    expect(mocks.sendWelcomeEmail).toHaveBeenCalledWith(
      'ayu@example.com',
      'Ayu',
    );
  });

  it('prevents user enumeration on forgotPassword and revokes sessions on resetPassword', async () => {
    const { service, mocks } = createMocks();
    mocks.userFindUnique.mockResolvedValue(null);

    const unknownRes = await service.forgotPassword({
      email: 'nobody@example.com',
    });
    expect(unknownRes).toEqual({ requested: true });
    expect(mocks.sendPasswordReset).not.toHaveBeenCalled();

    mocks.prtFindUnique.mockResolvedValue({
      id: 'prt-1',
      userId: 'u-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const resetRes = await service.resetPassword({
      token: 'reset-tok',
      newPassword: 'NewStrongPassword123!',
    });
    expect(resetRes).toEqual({ reset: true });
    expect(mocks.txRtUpdateMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });

    mocks.prtFindUnique.mockResolvedValue(null);
    await expect(
      service.resetPassword({
        token: 'bad-tok',
        newPassword: 'NewStrongPassword123!',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws ServiceUnavailableException when Google OAuth is not configured', async () => {
    const { service } = createMocks(undefined);
    await expect(
      service.loginWithGoogle({ idToken: 'fake-google-token' }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('verifies Google ID token and signs in existing verified user', async () => {
    const { service, mocks } = createMocks('google-client-id-123');
    const googleClient = (
      service as unknown as {
        googleClient: { verifyIdToken: ReturnType<typeof vi.fn> };
      }
    ).googleClient;
    googleClient.verifyIdToken = vi.fn().mockResolvedValue({
      getPayload: () => ({
        sub: 'google-sub-1',
        email: 'ayu@example.com',
        email_verified: true,
        name: 'Ayu Google',
      }),
    });

    mocks.oauthFindUnique.mockResolvedValue({
      user: {
        id: 'u-1',
        email: 'ayu@example.com',
        fullName: 'Ayu Google',
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        partner: null,
      },
    });

    const res = await service.loginWithGoogle({ idToken: 'valid-id-token' });
    expect(res.user.email).toBe('ayu@example.com');
    expect(res.tokens.accessToken).toBeTruthy();
  });
});
