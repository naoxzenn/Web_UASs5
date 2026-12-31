import { BadRequestException } from '@nestjs/common';
import { DpType } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { MediaService } from '../media/media.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { ListingsService } from './listings.service.js';

describe('ListingsService DP Validation', () => {
  const service = new ListingsService(
    {} as unknown as PrismaService,
    { log: vi.fn() } as unknown as AuditService,
    {} as unknown as MediaService,
    { create: vi.fn(), notifyAdmins: vi.fn() } as unknown as NotificationsService,
  );

  it('accepts percentage DP >= 10% and <= 100%', () => {
    expect(() =>
      service.validateDpConfiguration(DpType.PERCENTAGE, 30, 1000000),
    ).not.toThrow();
    expect(() =>
      service.validateDpConfiguration(DpType.PERCENTAGE, 10, 1000000),
    ).not.toThrow();
  });

  it('rejects percentage DP < 10% or > 100%', () => {
    expect(() =>
      service.validateDpConfiguration(DpType.PERCENTAGE, 5, 1000000),
    ).toThrow(BadRequestException);
    expect(() =>
      service.validateDpConfiguration(DpType.PERCENTAGE, 120, 1000000),
    ).toThrow(BadRequestException);
  });

  it('accepts fixed DP >= 10% of basePrice and <= basePrice', () => {
    expect(() =>
      service.validateDpConfiguration(DpType.FIXED, 300000, 1000000),
    ).not.toThrow();
  });

  it('rejects fixed DP below 10% of basePrice or above basePrice', () => {
    expect(() =>
      service.validateDpConfiguration(DpType.FIXED, 50000, 1000000),
    ).toThrow(BadRequestException);
    expect(() =>
      service.validateDpConfiguration(DpType.FIXED, 1200000, 1000000),
    ).toThrow(BadRequestException);
  });
});
