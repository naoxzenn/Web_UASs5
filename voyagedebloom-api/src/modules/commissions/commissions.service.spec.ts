import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { CommissionsService } from './commissions.service.js';

describe('CommissionsService', () => {
  const mockPrisma = {} as unknown as PrismaService;
  const mockAudit = { log: vi.fn() } as unknown as AuditService;
  const mockNotifications = {
    create: vi.fn(),
  } as unknown as NotificationsService;
  const service = new CommissionsService(
    mockPrisma,
    mockAudit,
    mockNotifications,
  );

  it('calculates 10% platform commission and partner net amount accurately', () => {
    const result = service.calculateCommission(
      new Prisma.Decimal(1000000),
      new Prisma.Decimal(0),
    );

    expect(result.commissionableAmount.toString()).toBe('1000000');
    expect(result.commissionRateSnapshot.toString()).toBe('0.1');
    expect(result.commissionAmount.toString()).toBe('100000');
    expect(result.partnerNetAmount.toString()).toBe('900000');
  });

  it('applies discount before calculating 10% commission', () => {
    const result = service.calculateCommission(
      new Prisma.Decimal(1000000),
      new Prisma.Decimal(200000),
    );

    expect(result.commissionableAmount.toString()).toBe('800000');
    expect(result.commissionAmount.toString()).toBe('80000');
    expect(result.partnerNetAmount.toString()).toBe('720000');
  });

  it('throws BadRequestException when discount exceeds subtotal', () => {
    expect(() =>
      service.calculateCommission(
        new Prisma.Decimal(500000),
        new Prisma.Decimal(600000),
      ),
    ).toThrow(BadRequestException);
  });
});
