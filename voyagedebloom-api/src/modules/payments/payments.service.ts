import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BookingStatus,
  GatewayPaymentStatus,
  NotificationType,
  PaymentStatus,
  Prisma,
  RemainingPaymentStatus,
} from '@prisma/client';
import {
  generateOpaqueToken,
  safeCompare,
} from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { CommissionsService } from '../commissions/commissions.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { XenditInvoiceWebhookPayload } from './dto/payment.dto.js';

interface XenditCreateInvoiceResponse {
  id: string;
  external_id: string;
  invoice_url: string;
  status: string;
  expiry_date?: string;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly xenditSecretKey?: string;
  private readonly xenditWebhookToken?: string;
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly bookingsService: BookingsService,
    private readonly commissionsService: CommissionsService,
    private readonly notificationsService: NotificationsService,
    private readonly mailService: MailService,
    private readonly auditService: AuditService,
  ) {
    this.xenditSecretKey = this.configService.get<string>('xendit.secretKey');
    this.xenditWebhookToken = this.configService.get<string>(
      'xendit.webhookToken',
    );
    this.frontendUrl =
      this.configService.get<string>('frontendUrl') ?? 'http://localhost:3000';
  }

  async createDpPaymentRequest(customerId: string, bookingId: string) {
    if (!this.xenditSecretKey) {
      throw new ServiceUnavailableException(
        'Xendit payment gateway is not configured (XENDIT_SECRET_KEY missing)',
      );
    }

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        customer: { select: { email: true, fullName: true } },
        listing: { select: { title: true } },
      },
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.customerId !== customerId) {
      throw new ForbiddenException('You do not own this booking');
    }
    if (booking.status !== BookingStatus.PENDING_PAYMENT) {
      throw new BadRequestException(
        `Cannot create DP payment when booking status is ${booking.status}`,
      );
    }
    if (booking.paymentDeadline && booking.paymentDeadline < new Date()) {
      throw new BadRequestException('Booking DP payment deadline has expired');
    }

    const existingPending = await this.prisma.payment.findFirst({
      where: {
        bookingId: booking.id,
        status: GatewayPaymentStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
    });
    if (existingPending) {
      return existingPending;
    }

    const referenceId = `VDB-DP-${booking.bookingCode}-${generateOpaqueToken(4).toUpperCase()}`;
    const dpAmountNumber = Number(booking.dpAmount);
    const invoiceDurationSeconds = booking.paymentDeadline
      ? Math.max(
          300,
          Math.floor((booking.paymentDeadline.getTime() - Date.now()) / 1000),
        )
      : 1800;

    const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;
    const response = await fetch('https://api.xendit.co/v2/invoices', {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        external_id: referenceId,
        amount: dpAmountNumber,
        payer_email: booking.customer.email,
        description: `Down Payment for ${booking.listing.title} (${booking.bookingCode})`,
        invoice_duration: invoiceDurationSeconds,
        currency: booking.currency,
        success_redirect_url: `${this.frontendUrl}/bookings/${booking.id}?payment=success`,
        failure_redirect_url: `${this.frontendUrl}/bookings/${booking.id}?payment=failed`,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      this.logger.error(`Xendit create invoice failed: ${errorText}`);
      throw new ServiceUnavailableException(
        'Failed to create payment invoice with Xendit',
      );
    }

    const invoice = (await response.json()) as XenditCreateInvoiceResponse;

    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          bookingId: booking.id,
          referenceId,
          xenditInvoiceId: invoice.id,
          xenditPaymentUrl: invoice.invoice_url,
          provider: 'XENDIT',
          amount: booking.dpAmount,
          currency: booking.currency,
          status: GatewayPaymentStatus.PENDING,
          expiresAt: invoice.expiry_date
            ? new Date(invoice.expiry_date)
            : booking.paymentDeadline,
          rawResponse: invoice as unknown as Prisma.InputJsonValue,
        },
      });

      await tx.booking.update({
        where: { id: booking.id },
        data: { paymentStatus: PaymentStatus.DP_PENDING },
      });

      return payment;
    });
  }

  async getPaymentStatus(userId: string, paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        booking: { select: { customerId: true, partner: { select: { userId: true } } } },
      },
    });
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    if (
      payment.booking.customerId !== userId &&
      payment.booking.partner.userId !== userId
    ) {
      throw new ForbiddenException('You do not have access to this payment');
    }
    return payment;
  }

  verifyXenditWebhookToken(callbackToken: string | undefined): void {
    if (!this.xenditWebhookToken) {
      throw new ServiceUnavailableException(
        'XENDIT_WEBHOOK_TOKEN is not configured',
      );
    }
    if (!callbackToken || !safeCompare(callbackToken, this.xenditWebhookToken)) {
      throw new UnauthorizedException('Invalid Xendit webhook callback token');
    }
  }

  async handleXenditWebhook(
    callbackToken: string | undefined,
    payload: XenditInvoiceWebhookPayload,
  ): Promise<{ received: true; deduplicated?: boolean }> {
    this.verifyXenditWebhookToken(callbackToken);

    if (!payload.id || !payload.external_id || !payload.status) {
      throw new BadRequestException('Invalid Xendit webhook payload');
    }

    const idempotencyKey = `xendit:${payload.id}:${payload.status}`;

    const existingEvent = await this.prisma.paymentWebhookEvent.findUnique({
      where: { idempotencyKey },
    });
    if (existingEvent?.processed) {
      return { received: true, deduplicated: true };
    }

    if (!existingEvent) {
      await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: 'XENDIT',
          idempotencyKey,
          eventType: `INVOICE_${payload.status}`,
          externalId: payload.external_id,
          payload: payload as unknown as Prisma.InputJsonValue,
        },
      });
    }

    const payment = await this.prisma.payment.findFirst({
      where: {
        OR: [
          { referenceId: payload.external_id },
          { xenditInvoiceId: payload.id },
        ],
      },
      include: {
        booking: {
          include: {
            customer: { select: { email: true, fullName: true } },
            listing: { select: { title: true } },
          },
        },
      },
    });

    if (!payment) {
      await this.prisma.paymentWebhookEvent.update({
        where: { idempotencyKey },
        data: {
          processed: true,
          processedAt: new Date(),
          errorMessage: 'Payment record not found',
        },
      });
      return { received: true };
    }

    const normalizedStatus = payload.status.toUpperCase();

    if (normalizedStatus === 'PAID' || normalizedStatus === 'SETTLED') {
      if (payment.status === GatewayPaymentStatus.PAID) {
        await this.prisma.paymentWebhookEvent.update({
          where: { idempotencyKey },
          data: { processed: true, processedAt: new Date() },
        });
        return { received: true, deduplicated: true };
      }

      const paidAt = payload.paid_at ? new Date(payload.paid_at) : new Date();

      await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: GatewayPaymentStatus.PAID,
            paymentMethod:
              payload.payment_channel ?? payload.payment_method ?? 'XENDIT',
            paidAt,
            rawResponse: payload as unknown as Prisma.InputJsonValue,
          },
        });

        const booking = payment.booking;
        const nextPaymentStatus = booking.remainingAmount.lte(0)
          ? PaymentStatus.FULLY_PAID
          : PaymentStatus.PARTIALLY_PAID;
        const nextRemainingStatus = booking.remainingAmount.lte(0)
          ? RemainingPaymentStatus.WAIVED
          : RemainingPaymentStatus.DUE;

        await tx.booking.update({
          where: { id: booking.id },
          data: {
            status: BookingStatus.CONFIRMED,
            confirmedAt: paidAt,
            paidAmount: booking.paidAmount.add(payment.amount),
            paymentStatus: nextPaymentStatus,
            remainingPaymentStatus: nextRemainingStatus,
          },
        });

        await tx.bookingStatusHistory.create({
          data: {
            bookingId: booking.id,
            fromStatus: booking.status,
            toStatus: BookingStatus.CONFIRMED,
            reason: `DP payment verified via Xendit (${payment.referenceId})`,
          },
        });

        await this.commissionsService.recordDpAndCommissionOnPayment(
          tx,
          booking,
          payment.id,
        );

        await this.notificationsService.create(
          {
            userId: booking.customerId,
            type: NotificationType.PAYMENT_CONFIRMED,
            title: 'DP Payment Received',
            message: `Your DP payment for booking ${booking.bookingCode} is confirmed.`,
            entityType: 'Booking',
            entityId: booking.id,
          },
          tx,
        );

        await this.auditService.log(
          {
            action: 'PAYMENT_DP_CONFIRMED',
            entityType: 'Payment',
            entityId: payment.id,
            newValues: {
              bookingId: booking.id,
              amount: payment.amount.toString(),
              xenditInvoiceId: payload.id,
            },
          },
          tx,
        );

        await tx.paymentWebhookEvent.update({
          where: { idempotencyKey },
          data: { processed: true, processedAt: new Date() },
        });
      });

      await this.mailService.sendPaymentConfirmation(
        payment.booking.customer.email,
        payment.booking.customer.fullName,
        payment.booking.bookingCode,
        payment.amount.toString(),
      );
      await this.mailService.sendBookingConfirmation(
        payment.booking.customer.email,
        payment.booking.customer.fullName,
        payment.booking.bookingCode,
        payment.booking.listing.title,
        payment.booking.dpAmount.toString(),
        payment.booking.remainingAmount.toString(),
      );
    } else if (normalizedStatus === 'EXPIRED') {
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: GatewayPaymentStatus.EXPIRED,
            rawResponse: payload as unknown as Prisma.InputJsonValue,
          },
        });

        if (payment.booking.status === BookingStatus.PENDING_PAYMENT) {
          if (payment.booking.inventoryLocked) {
            await this.bookingsService.releaseBookingInventory(
              tx,
              payment.booking,
            );
          }
          await tx.booking.update({
            where: { id: payment.booking.id },
            data: {
              status: BookingStatus.EXPIRED,
              paymentStatus: PaymentStatus.DP_EXPIRED,
              inventoryLocked: false,
            },
          });
          await tx.bookingStatusHistory.create({
            data: {
              bookingId: payment.booking.id,
              fromStatus: payment.booking.status,
              toStatus: BookingStatus.EXPIRED,
              reason: 'DP payment expired via Xendit webhook',
            },
          });
        }

        await tx.paymentWebhookEvent.update({
          where: { idempotencyKey },
          data: { processed: true, processedAt: new Date() },
        });
      });
    } else {
      await this.prisma.paymentWebhookEvent.update({
        where: { idempotencyKey },
        data: { processed: true, processedAt: new Date() },
      });
    }

    return { received: true };
  }
}
