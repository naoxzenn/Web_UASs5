import { BadRequestException } from '@nestjs/common';
import { BookingStatus, DpType, Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { CommissionsService } from '../commissions/commissions.service.js';
import type { InventoryService } from '../inventory/inventory.service.js';
import type { MailService } from '../mail/mail.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { BookingsService } from './bookings.service.js';

describe('BookingsService', () => {
  const service = new BookingsService(
    {} as unknown as PrismaService,
    {} as unknown as InventoryService,
    {} as unknown as CommissionsService,
    {} as unknown as NotificationsService,
    {} as unknown as MailService,
    { log: vi.fn() } as unknown as AuditService,
  );

  it('allows valid booking state transitions', () => {
    expect(() =>
      service.assertValidTransition(
        BookingStatus.PENDING_CONFIRMATION,
        BookingStatus.PENDING_PAYMENT,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertValidTransition(
        BookingStatus.PENDING_PAYMENT,
        BookingStatus.CONFIRMED,
      ),
    ).not.toThrow();
    expect(() =>
      service.assertValidTransition(
        BookingStatus.CONFIRMED,
        BookingStatus.COMPLETED,
      ),
    ).not.toThrow();
  });

  it('rejects invalid booking state transitions', () => {
    expect(() =>
      service.assertValidTransition(
        BookingStatus.PENDING_CONFIRMATION,
        BookingStatus.COMPLETED,
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      service.assertValidTransition(
        BookingStatus.CANCELLED,
        BookingStatus.CONFIRMED,
      ),
    ).toThrow(BadRequestException);
  });

  it('calculates DP amount for percentage and fixed types', () => {
    const pctDp = service.calculateDpAmount(
      DpType.PERCENTAGE,
      new Prisma.Decimal(30),
      new Prisma.Decimal(1000000),
    );
    expect(pctDp.toString()).toBe('300000');

    const fixedDp = service.calculateDpAmount(
      DpType.FIXED,
      new Prisma.Decimal(250000),
      new Prisma.Decimal(1000000),
    );
    expect(fixedDp.toString()).toBe('250000');
  });
});
