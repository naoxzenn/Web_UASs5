import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  BusinessType,
  PartnerApplicationStatus,
  PartnerStatus,
  PartnerVerificationStatus,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { PartnersService } from './partners.service.js';

describe('PartnersService', () => {
  const createMocks = () => {
    const partnerFindUnique = vi.fn();
    const partnerUpdate = vi.fn();
    const appFindFirst = vi.fn();
    const appFindUnique = vi.fn();
    const appCreate = vi.fn();
    const appUpdate = vi.fn();
    const listingGroupBy = vi.fn();

    const prisma = {
      partner: { findUnique: partnerFindUnique, update: partnerUpdate },
      partnerApplication: {
        findFirst: appFindFirst,
        findUnique: appFindUnique,
        create: appCreate,
        update: appUpdate,
      },
      listing: { groupBy: listingGroupBy },
    } as unknown as PrismaService;

    const auditService = {
      log: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;

    const notificationsService = {
      create: vi.fn().mockResolvedValue(undefined),
      notifyAdmins: vi.fn().mockResolvedValue(undefined),
    } as unknown as NotificationsService;

    const service = new PartnersService(
      prisma,
      auditService,
      notificationsService,
    );
    return {
      service,
      mocks: {
        partnerFindUnique,
        partnerUpdate,
        appFindFirst,
        appFindUnique,
        appCreate,
        appUpdate,
        listingGroupBy,
      },
    };
  };

  it('submits a new partner application and prevents duplicate pending application', async () => {
    const { service, mocks } = createMocks();
    mocks.partnerFindUnique.mockResolvedValue(null);
    mocks.appFindFirst.mockResolvedValue(null);
    mocks.appCreate.mockResolvedValue({
      id: 'app-1',
      businessName: 'Ubud Bloom Villa',
      status: PartnerApplicationStatus.PENDING,
    });

    const created = await service.applyAsPartner('u-1', {
      businessName: 'Ubud Bloom Villa',
      businessType: BusinessType.HOTEL,
      contactPerson: 'Made Wijaya',
      operationalEmail: 'ops@ubudbloom.com',
      phone: '+628123456789',
      address: 'Jl. Raya Ubud 10',
      city: 'Gianyar',
      province: 'Bali',
    });

    expect(created.status).toBe(PartnerApplicationStatus.PENDING);

    mocks.appFindFirst.mockResolvedValue({ id: 'app-1' });
    await expect(
      service.applyAsPartner('u-1', {
        businessName: 'Ubud Bloom Villa',
        businessType: BusinessType.HOTEL,
        contactPerson: 'Made Wijaya',
        operationalEmail: 'ops@ubudbloom.com',
        phone: '+628123456789',
        address: 'Jl. Raya Ubud 10',
        city: 'Gianyar',
        province: 'Bali',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('allows owner to update and resubmit a REJECTED application only', async () => {
    const { service, mocks } = createMocks();
    mocks.appFindUnique.mockResolvedValue({
      id: 'app-1',
      userId: 'u-1',
      status: PartnerApplicationStatus.REJECTED,
    });
    mocks.appFindFirst.mockResolvedValue(null);
    mocks.appUpdate.mockResolvedValue({
      id: 'app-1',
      businessName: 'Ubud Bloom Villa Updated',
      status: PartnerApplicationStatus.PENDING,
      rejectionReason: null,
      updatedAt: new Date(),
    });

    const updated = await service.updateRejectedApplication('u-1', 'app-1', {
      businessName: 'Ubud Bloom Villa Updated',
    });
    expect(updated.status).toBe(PartnerApplicationStatus.PENDING);

    // Non-owner rejected
    mocks.appFindUnique.mockResolvedValue({
      id: 'app-1',
      userId: 'other-user',
      status: PartnerApplicationStatus.REJECTED,
    });
    await expect(
      service.updateRejectedApplication('u-1', 'app-1', {}),
    ).rejects.toThrow(ForbiddenException);

    // Non-REJECTED application cannot be resubmitted
    mocks.appFindUnique.mockResolvedValue({
      id: 'app-1',
      userId: 'u-1',
      status: PartnerApplicationStatus.APPROVED,
    });
    await expect(
      service.updateRejectedApplication('u-1', 'app-1', {}),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns partner profile with listing summary and blocks suspended partner updates', async () => {
    const { service, mocks } = createMocks();
    mocks.partnerFindUnique.mockResolvedValue({
      id: 'p-1',
      userId: 'u-1',
      businessName: 'Ubud Bloom',
      status: PartnerStatus.ACTIVE,
      verificationStatus: PartnerVerificationStatus.VERIFIED,
    });
    mocks.listingGroupBy.mockResolvedValue([
      { publicationStatus: 'PUBLISHED', _count: { _all: 2 } },
      { publicationStatus: 'DRAFT', _count: { _all: 1 } },
    ]);

    const profile = await service.getMyPartnerProfile('u-1');
    expect(profile.listingsSummary.total).toBe(3);
    expect(profile.listingsSummary.byStatus.PUBLISHED).toBe(2);

    // Suspended partner cannot update profile
    mocks.partnerFindUnique.mockResolvedValue({
      id: 'p-1',
      userId: 'u-1',
      status: PartnerStatus.SUSPENDED,
      verificationStatus: PartnerVerificationStatus.VERIFIED,
    });
    await expect(
      service.updateMyPartnerProfile('u-1', { businessName: 'New Name' }),
    ).rejects.toThrow(ForbiddenException);

    // Missing partner profile throws NotFoundException
    mocks.partnerFindUnique.mockResolvedValue(null);
    await expect(service.getMyPartnerProfile('u-missing')).rejects.toThrow(
      NotFoundException,
    );
  });
});
