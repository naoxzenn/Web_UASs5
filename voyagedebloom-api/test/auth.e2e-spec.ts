import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { UserRole, UserStatus } from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { generateOpaqueToken, sha256 } from '../src/common/utils/crypto.util.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MailService } from '../src/modules/mail/mail.service.js';

describe('Authentication & Authorization E2E (Live MySQL)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailService: MailService;

  const createdUserIds: string[] = [];
  const runSuffix = Date.now();
  const customerEmail = `e2e.customer.${runSuffix}@example.com`;
  const partnerEmail = `e2e.partner.${runSuffix}@example.com`;
  const adminEmail = `e2e.admin.${runSuffix}@example.com`;
  const password = 'StrongE2EPassword123!';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    mailService = app.get(MailService);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
    await app.close();
  });

  it('1 & 2. Registration + Argon2id hash + Email Verification lifecycle', async () => {
    const spyMail = vi
      .spyOn(mailService, 'sendEmailVerification')
      .mockResolvedValue({ sent: true });
    const spyWelcome = vi
      .spyOn(mailService, 'sendWelcomeEmail')
      .mockResolvedValue({ sent: true });

    const regRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: customerEmail,
        password,
        fullName: 'E2E Customer',
        phone: '+628123456789',
      })
      .expect(201);

    expect(regRes.body.success).toBe(true);
    const userId = regRes.body.data.user.id as string;
    createdUserIds.push(userId);

    expect(regRes.body.data.user.role).toBe(UserRole.CUSTOMER);
    expect(regRes.body.data.user.status).toBe(UserStatus.PENDING_VERIFICATION);
    expect(regRes.body.data.tokens).toBeNull();
    expect(regRes.body.data.requiresEmailVerification).toBe(true);

    // No refresh token session should exist before verification
    const preVerifyRtCount = await prisma.refreshToken.count({
      where: { userId },
    });
    expect(preVerifyRtCount).toBe(0);

    // PENDING_VERIFICATION user cannot login -> 403
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password })
      .expect(403);

    // Check Argon2id hash in MySQL
    const dbUser = await prisma.user.findUnique({ where: { id: userId } });
    expect(dbUser?.passwordHash).toMatch(/^\$argon2id\$/);

    // Check verification token record in MySQL
    const evtRecord = await prisma.emailVerificationToken.findFirst({
      where: { userId },
    });
    expect(evtRecord).toBeTruthy();

    // Invalid verification token -> 400
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: 'invalid-verification-token' })
      .expect(400);

    // Expired verification token -> 400
    const expiredPlain = generateOpaqueToken(16);
    await prisma.emailVerificationToken.create({
      data: {
        userId,
        tokenHash: sha256(expiredPlain),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: expiredPlain })
      .expect(400);

    // Valid verification token extracted from MailService call -> 200
    expect(spyMail).toHaveBeenCalledTimes(1);
    const validPlainToken = spyMail.mock.calls[0][2];

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: validPlainToken })
      .expect(200);

    // Reuse same verification token -> 400
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: validPlainToken })
      .expect(400);

    const verifiedUser = await prisma.user.findUnique({ where: { id: userId } });
    expect(verifiedUser?.status).toBe(UserStatus.ACTIVE);
    expect(verifiedUser?.emailVerifiedAt).toBeTruthy();
    expect(spyWelcome).toHaveBeenCalledTimes(1);

    spyMail.mockRestore();
    spyWelcome.mockRestore();
  });

  it('3, 4 & 5. Login, Refresh Rotation, Reuse Detection, and Logout', async () => {
    // Wrong password -> 401
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password: 'WrongPassword!' })
      .expect(401);

    // Valid login -> 200
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password })
      .expect(200);

    const access1 = loginRes.body.data.tokens.accessToken as string;
    const refresh1 = loginRes.body.data.tokens.refreshToken as string;
    expect(access1).toBeTruthy();
    expect(refresh1).toBeTruthy();

    // GET /users/me with valid access token -> 200
    const meRes = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${access1}`)
      .expect(200);
    expect(meRes.body.data.email).toBe(customerEmail);

    // Refresh token rotation -> 200
    const refreshRes = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refresh1 })
      .expect(200);
    const refresh2 = refreshRes.body.data.tokens.refreshToken as string;
    expect(refreshRes.body.data.tokens.accessToken).toBeTruthy();
    expect(refresh2).not.toBe(refresh1);

    // Reuse of old refresh1 -> 401 AND revokes refresh2 as well!
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refresh1 })
      .expect(401);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refresh2 })
      .expect(401);

    // Login again and test logout
    const loginRes2 = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password })
      .expect(200);
    const access3 = loginRes2.body.data.tokens.accessToken as string;
    const refresh3 = loginRes2.body.data.tokens.refreshToken as string;

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${access3}`)
      .send({ refreshToken: refresh3 })
      .expect(200);

    // Revoked refresh3 cannot be used again -> 401
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refresh3 })
      .expect(401);

    // Suspended user cannot login -> 403
    const userId = loginRes.body.data.user.id as string;
    await prisma.user.update({
      where: { id: userId },
      data: { status: UserStatus.SUSPENDED },
    });
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password })
      .expect(403);

    // Refresh token cannot be used when user is PENDING_VERIFICATION -> 403
    await prisma.user.update({
      where: { id: userId },
      data: { status: UserStatus.ACTIVE },
    });
    const activeLoginForRt = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password })
      .expect(200);
    const pendingTestRt = activeLoginForRt.body.data.tokens
      .refreshToken as string;
    await prisma.user.update({
      where: { id: userId },
      data: { status: UserStatus.PENDING_VERIFICATION },
    });
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: pendingTestRt })
      .expect(403);

    await prisma.user.update({
      where: { id: userId },
      data: { status: UserStatus.ACTIVE },
    });
  });

  it('6. Password Reset (forgot, invalid/expired/valid token, session revocation)', async () => {
    const spyReset = vi
      .spyOn(mailService, 'sendPasswordReset')
      .mockResolvedValue({ sent: true });

    // Login first to have an active refresh token
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password })
      .expect(200);
    const activeRefresh = loginRes.body.data.tokens.refreshToken as string;
    const userId = loginRes.body.data.user.id as string;

    // Anti-enumeration for unknown email -> 200
    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'nonexistent.user@example.com' })
      .expect(200);
    expect(spyReset).not.toHaveBeenCalled();

    // Forgot password for existing user -> 200
    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: customerEmail })
      .expect(200);
    expect(spyReset).toHaveBeenCalledTimes(1);
    const resetPlainToken = spyReset.mock.calls[0][2];

    // Invalid reset token -> 400
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: 'invalid-reset-token', newPassword: 'NewPassword123!' })
      .expect(400);

    // Expired reset token -> 400
    const expiredReset = generateOpaqueToken(16);
    await prisma.passwordResetToken.create({
      data: {
        userId,
        tokenHash: sha256(expiredReset),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: expiredReset, newPassword: 'NewPassword123!' })
      .expect(400);

    // Valid reset token -> 200 and revokes activeRefresh
    const newPassword = 'UpdatedE2EPassword123!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: resetPlainToken, newPassword })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: activeRefresh })
      .expect(401);

    // Login with new password works -> 200
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customerEmail, password: newPassword })
      .expect(200);

    spyReset.mockRestore();
  });

  it('7. Google OAuth rejects forged/invalid ID token when GOOGLE_CLIENT_ID is set', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'forged.invalid.google.token' })
      .expect(401);
  });

  it('8. RBAC enforcement for CUSTOMER, PARTNER, ADMIN, and unauthenticated', async () => {
    const spyMail = vi
      .spyOn(mailService, 'sendEmailVerification')
      .mockResolvedValue({ sent: true });

    // Unauthenticated -> 401
    await request(app.getHttpServer()).get('/api/v1/users/me').expect(401);
    await request(app.getHttpServer()).get('/api/v1/admin/dashboard').expect(401);

    // Create PARTNER & ADMIN test accounts
    const pReg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: partnerEmail, password, fullName: 'E2E Partner' })
      .expect(201);
    const partnerUserId = pReg.body.data.user.id as string;
    createdUserIds.push(partnerUserId);
    await prisma.user.update({
      where: { id: partnerUserId },
      data: { role: UserRole.PARTNER, status: UserStatus.ACTIVE },
    });

    const aReg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: adminEmail, password, fullName: 'E2E Admin' })
      .expect(201);
    const adminUserId = aReg.body.data.user.id as string;
    createdUserIds.push(adminUserId);
    await prisma.user.update({
      where: { id: adminUserId },
      data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
    });

    const jwtService = app.get(JwtService);
    const configService = app.get(ConfigService);
    const jwtSecret = configService.get<string>('jwt.secret') ?? '';

    const custToken = await jwtService.signAsync(
      { sub: createdUserIds[0], email: customerEmail, role: UserRole.CUSTOMER },
      { secret: jwtSecret, expiresIn: '15m' },
    );
    const partnerToken = await jwtService.signAsync(
      { sub: partnerUserId, email: partnerEmail, role: UserRole.PARTNER },
      { secret: jwtSecret, expiresIn: '15m' },
    );
    const adminToken = await jwtService.signAsync(
      { sub: adminUserId, email: adminEmail, role: UserRole.ADMIN },
      { secret: jwtSecret, expiresIn: '15m' },
    );

    // CUSTOMER cannot access PARTNER or ADMIN endpoints -> 403
    await request(app.getHttpServer())
      .get('/api/v1/partners/me/listings')
      .set('Authorization', `Bearer ${custToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${custToken}`)
      .expect(403);

    // PARTNER cannot access ADMIN endpoints -> 403
    await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${partnerToken}`)
      .expect(403);

    // ADMIN can access ADMIN endpoints -> 200
    await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    spyMail.mockRestore();
  });

  it('10. Rate limiting enforces 429 on /auth/forgot-password after 5 requests', async () => {
    const spyReset = vi
      .spyOn(mailService, 'sendPasswordReset')
      .mockResolvedValue({ sent: true });

    let got429 = false;
    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'ratelimit-test@example.com' });
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    expect(got429).toBe(true);
    spyReset.mockRestore();
  });
});
