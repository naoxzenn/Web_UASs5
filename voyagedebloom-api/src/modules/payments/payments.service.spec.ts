import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { BookingsService } from '../bookings/bookings.service.js';
import type { CommissionsService } from '../commissions/commissions.service.js';
import type { MailService } from '../mail/mail.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { PaymentsService } from './payments.service.js';

describe('PaymentsService Xendit Webhook', () => {
  const createService = (
    prismaOverrides: Partial<PrismaService> = {},
  ): PaymentsService => {
    const configService = {
      get: vi.fn((key: string) => {
        if (key === 'xendit.webhookToken') return 'test-webhook-secret';
        if (key === 'xendit.secretKey') return 'xnd_development_test';
        if (key === 'frontendUrl') return 'http://localhost:3000';
        return undefined;
      }),
    } as unknown as ConfigService;

    return new PaymentsService(
      prismaOverrides as unknown as PrismaService,
      configService,
      {} as unknown as BookingsService,
      {} as unknown as CommissionsService,
      {} as unknown as NotificationsService,
      {} as unknown as MailService,
      { log: vi.fn() } as unknown as AuditService,
    );
  };

  it('rejects webhook requests with invalid callback token', () => {
    const service = createService();
    expect(() => service.verifyXenditWebhookToken('wrong-token')).toThrow(
      UnauthorizedException,
    );
    expect(() => service.verifyXenditWebhookToken(undefined)).toThrow(
      UnauthorizedException,
    );
  });

  it('accepts webhook requests with matching callback token', () => {
    const service = createService();
    expect(() =>
      service.verifyXenditWebhookToken('test-webhook-secret'),
    ).not.toThrow();
  });

  it('deduplicates already processed webhook events', async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: 'evt-1',
      idempotencyKey: 'xendit:inv_123:PAID',
      processed: true,
    });

    const service = createService({
      paymentWebhookEvent: { findUnique } as unknown as PrismaService['paymentWebhookEvent'],
    });

    const result = await service.handleXenditWebhook('test-webhook-secret', {
      id: 'inv_123',
      external_id: 'VDB-DP-1',
      status: 'PAID',
      amount: 300000,
    });

    expect(result).toEqual({ received: true, deduplicated: true });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
