import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  BusinessType,
  PartnerApplicationStatus,
  PartnerStatus,
  UserRole,
  UserStatus,
} from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';

describe('Partner Management E2E (Live MySQL)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let jwtSecret: string;

  const createdUserIds: string[] = [];
  const suffix = Date.now();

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
    jwtService = app.get(JwtService);
    jwtSecret = app.get(ConfigService).get<string>('jwt.secret') ?? '';
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: createdUserIds } },
      });
      await prisma.partner.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.partnerApplication.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
    await app.close();
  });

  async function createTestUser(email: string, role: UserRole) {
    const user = await prisma.user.create({
      data: {
        email,
        fullName: `Test ${role}`,
        role,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
      },
    });
    createdUserIds.push(user.id);
    const token = await jwtService.signAsync(
      { sub: user.id, email: user.email, role: user.role },
      { secret: jwtSecret, expiresIn: '15m' },
    );
    return { user, token };
  }

  it('handles application validation, duplicate check, admin rejection, resubmission, concurrent approval, isolation, and suspension', async () => {
    const customer = await createTestUser(
      `partner.e2e.cust.${suffix}@example.com`,
      UserRole.CUSTOMER,
    );
    const otherCustomer = await createTestUser(
      `partner.e2e.other.${suffix}@example.com`,
      UserRole.CUSTOMER,
    );
    const admin = await createTestUser(
      `partner.e2e.admin.${suffix}@example.com`,
      UserRole.ADMIN,
    );

    // 1. Validation check (missing required fields -> 400)
    await request(app.getHttpServer())
      .post('/api/v1/partners/apply')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ businessName: '' })
      .expect(400);

    // 2. Customer submits partner application -> 201
    const applyRes = await request(app.getHttpServer())
      .post('/api/v1/partners/apply')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        businessName: `Bloom Villa ${suffix}`,
        businessType: BusinessType.HOTEL,
        contactPerson: 'Made Wijaya',
        operationalEmail: `ops.${suffix}@bloomvilla.com`,
        phone: '+628123456789',
        address: 'Jl. Raya Ubud No. 18',
        city: 'Gianyar',
        province: 'Bali',
        description: 'Boutique eco-resort in Ubud',
      })
      .expect(201);

    const applicationId = applyRes.body.data.id as string;
    expect(applyRes.body.data.status).toBe(PartnerApplicationStatus.PENDING);

    // 3. Duplicate pending application -> 409
    await request(app.getHttpServer())
      .post('/api/v1/partners/apply')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        businessName: `Bloom Villa ${suffix}`,
        businessType: BusinessType.HOTEL,
        contactPerson: 'Made Wijaya',
        operationalEmail: `ops.${suffix}@bloomvilla.com`,
        phone: '+628123456789',
        address: 'Jl. Raya Ubud No. 18',
        city: 'Gianyar',
        province: 'Bali',
      })
      .expect(409);

    // 4. Unauthorized access: CUSTOMER cannot access admin applications or /partners/me -> 403
    await request(app.getHttpServer())
      .get('/api/v1/admin/partner-applications')
      .set('Authorization', `Bearer ${customer.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/partners/me')
      .set('Authorization', `Bearer ${customer.token}`)
      .expect(403);

    // 5. Admin inspects detail & rejects application -> role remains CUSTOMER
    await request(app.getHttpServer())
      .get(`/api/v1/admin/partner-applications/${applicationId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);

    const rejectRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ approved: false, rejectionReason: 'Please add complete address' })
      .expect(201);
    expect(rejectRes.body.data.status).toBe(PartnerApplicationStatus.REJECTED);

    const userAfterReject = await prisma.user.findUnique({
      where: { id: customer.user.id },
    });
    expect(userAfterReject?.role).toBe(UserRole.CUSTOMER);

    // 6. Other customer cannot update someone else's rejected application -> 403
    await request(app.getHttpServer())
      .patch(`/api/v1/partners/applications/${applicationId}`)
      .set('Authorization', `Bearer ${otherCustomer.token}`)
      .send({ address: 'Hijacked address' })
      .expect(403);

    // 7. Owner updates & resubmits rejected application -> PENDING
    const resubmitRes = await request(app.getHttpServer())
      .patch(`/api/v1/partners/applications/${applicationId}`)
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ address: 'Jl. Raya Ubud No. 18A, Banjar Tengah' })
      .expect(200);
    expect(resubmitRes.body.data.status).toBe(PartnerApplicationStatus.PENDING);

    // 8. Concurrent approval by two admin requests -> exactly 1 succeeds, 1 gets 409
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ approved: true }),
      request(app.getHttpServer())
        .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ approved: true }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const userAfterApprove = await prisma.user.findUnique({
      where: { id: customer.user.id },
    });
    expect(userAfterApprove?.role).toBe(UserRole.PARTNER);

    // 9. Partner accesses own profile + listing summary -> 200
    const partnerToken = await jwtService.signAsync(
      { sub: customer.user.id, email: customer.user.email, role: UserRole.PARTNER },
      { secret: jwtSecret, expiresIn: '15m' },
    );

    const profileRes = await request(app.getHttpServer())
      .get('/api/v1/partners/me')
      .set('Authorization', `Bearer ${partnerToken}`)
      .expect(200);
    expect(profileRes.body.data.contactPerson).toBe('Made Wijaya');
    expect(profileRes.body.data.province).toBe('Bali');
    expect(profileRes.body.data.listingsSummary).toBeDefined();

    // Update allowed business info -> 200
    await request(app.getHttpServer())
      .patch('/api/v1/partners/me')
      .set('Authorization', `Bearer ${partnerToken}`)
      .send({ city: 'Ubud' })
      .expect(200);

    // 10. Suspended partner cannot update business profile -> 403
    await prisma.partner.update({
      where: { userId: customer.user.id },
      data: { status: PartnerStatus.SUSPENDED },
    });
    await request(app.getHttpServer())
      .patch('/api/v1/partners/me')
      .set('Authorization', `Bearer ${partnerToken}`)
      .send({ city: 'Denpasar' })
      .expect(403);
  });
});
