import {
  BadRequestException,
  ConflictException,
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
  PaymentSource,
  PaymentStatus,
  Prisma,
  RefundStatus,
  RemainingPaymentStatus,
  UserRole,
  type Payment,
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
import type {
  PaymentResponseDto,
  XenditInvoiceWebhookPayload,
} from './dto/payment.dto.js';

interface XenditInvoiceApiResponse {
  id: string;
  external_id: string;
  invoice_url?: string;
  status: string;
  amount?: number;
  paid_amount?: number;
  paid_at?: string;
  payment_method?: string;
  payment_channel?: string;
  currency?: string;
  expiry_date?: string;
}

const XENDIT_HTTP_TIMEOUT_MS = 10_000;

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

  formatPaymentResponse(payment: Payment): PaymentResponseDto {
    return {
      id: payment.id,
      bookingId: payment.bookingId,
      referenceId: payment.referenceId,
      xenditInvoiceId: payment.xenditInvoiceId,
      xenditPaymentUrl: payment.xenditPaymentUrl,
      provider: payment.provider,
      paymentMethod: payment.paymentMethod,
      amount: payment.amount.toString(),
      currency: payment.currency,
      status: payment.status,
      expiresAt: payment.expiresAt,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
      updatedAt: payment.updatedAt,
    };
  }

  private sanitizeXenditPayload(
    data: XenditInvoiceApiResponse | XenditInvoiceWebhookPayload,
  ): Prisma.InputJsonValue {
    return {
      id: data.id,
      external_id: data.external_id,
      status: data.status,
      amount: data.amount ?? null,
      paid_amount: data.paid_amount ?? null,
      currency: data.currency ?? null,
      payment_method: data.payment_method ?? null,
      payment_channel: data.payment_channel ?? null,
      expiry_date: data.expiry_date ?? null,
      paid_at: data.paid_at ?? null,
    };
  }

  async createDpPaymentRequest(
    customerId: string,
    bookingId: string,
  ): Promise<PaymentResponseDto> {
    if (!this.xenditSecretKey) {
      throw new ServiceUnavailableException(
        'Xendit payment gateway is not configured (XENDIT_SECRET_KEY missing)',
      );
    }

    // Lock booking row inside transaction to prevent concurrent duplicate invoice creation
    const claim = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId} FOR UPDATE`;

      const booking = await tx.booking.findUnique({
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
      if (booking.dpAmount.lte(0)) {
        throw new BadRequestException('DP amount must be greater than zero');
      }
      if (booking.currency !== 'IDR') {
        throw new BadRequestException(
          `Unsupported payment currency: ${booking.currency}`,
        );
      }

      const existingPending = await tx.payment.findFirst({
        where: {
          bookingId: booking.id,
          status: GatewayPaymentStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (existingPending) {
        if (!existingPending.xenditPaymentUrl) {
          throw new ConflictException(
            'A DP payment invoice creation is already in progress',
          );
        }
        return { reused: true as const, payment: existingPending, booking };
      }

      const referenceId = `VDB-DP-${booking.bookingCode}-${generateOpaqueToken(4).toUpperCase()}`;
      const created = await tx.payment.create({
        data: {
          bookingId: booking.id,
          referenceId,
          provider: 'XENDIT',
          amount: booking.dpAmount,
          currency: booking.currency,
          status: GatewayPaymentStatus.PENDING,
          expiresAt:
            booking.paymentDeadline ?? new Date(Date.now() + 30 * 60 * 1000),
        },
      });

      return { reused: false as const, payment: created, booking };
    });

    if (claim.reused) {
      return this.formatPaymentResponse(claim.payment);
    }

    const { payment, booking } = claim;
    const dpAmountNumber = Number(booking.dpAmount);
    const invoiceDurationSeconds = booking.paymentDeadline
      ? Math.max(
          300,
          Math.floor((booking.paymentDeadline.getTime() - Date.now()) / 1000),
        )
      : 1800;

    const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;

    let invoice: XenditInvoiceApiResponse;
    try {
      const response = await fetch('https://api.xendit.co/v2/invoices', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(XENDIT_HTTP_TIMEOUT_MS),
        body: JSON.stringify({
          external_id: payment.referenceId,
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
        const status = response.status;
        this.logger.error(
          `Xendit create invoice failed for ${payment.referenceId} with HTTP ${status}`,
        );
        await this.markLocalPaymentFailed(
          payment.id,
          `Xendit HTTP ${status}`,
        );
        throw new ServiceUnavailableException(
          'Failed to create payment invoice with payment gateway',
        );
      }

      invoice = (await response.json()) as XenditInvoiceApiResponse;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      this.logger.error(
        `Xendit create invoice request error for ${payment.referenceId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      await this.markLocalPaymentFailed(
        payment.id,
        'Gateway communication error or timeout',
      );
      throw new ServiceUnavailableException(
        'Payment gateway communication timed out or failed',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const updatedPayment = await tx.payment.update({
        where: { id: payment.id },
        data: {
          xenditInvoiceId: invoice.id,
          xenditPaymentUrl: invoice.invoice_url ?? null,
          expiresAt: invoice.expiry_date
            ? new Date(invoice.expiry_date)
            : payment.expiresAt,
          rawResponse: this.sanitizeXenditPayload(invoice),
        },
      });

      await tx.booking.updateMany({
        where: {
          id: booking.id,
          status: BookingStatus.PENDING_PAYMENT,
          paymentStatus: { in: [PaymentStatus.UNPAID, PaymentStatus.DP_FAILED] },
        },
        data: { paymentStatus: PaymentStatus.DP_PENDING },
      });

      return updatedPayment;
    });

    return this.formatPaymentResponse(updated);
  }

  private async markLocalPaymentFailed(
    paymentId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.payment.updateMany({
      where: {
        id: paymentId,
        status: GatewayPaymentStatus.PENDING,
        xenditInvoiceId: null,
      },
      data: {
        status: GatewayPaymentStatus.FAILED,
        rawResponse: { error: reason },
      },
    });
  }

  async getPaymentStatus(
    userId: string,
    paymentId: string,
  ): Promise<PaymentResponseDto> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        booking: {
          select: {
            customerId: true,
            partner: { select: { userId: true } },
          },
        },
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
    return this.formatPaymentResponse(payment);
  }

  async getPaymentsForBooking(
    customerId: string,
    bookingId: string,
  ): Promise<PaymentResponseDto[]> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: { id: true, customerId: true },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.customerId !== customerId) {
      throw new ForbiddenException('You do not have access to this booking');
    }

    const payments = await this.prisma.payment.findMany({
      where: { bookingId: booking.id },
      orderBy: { createdAt: 'desc' },
    });

    return payments.map((p) => this.formatPaymentResponse(p));
  }

  async syncPaymentStatus(
    userId: string,
    userRole: UserRole,
    paymentId: string,
  ): Promise<{ payment: PaymentResponseDto; synced: boolean; deduplicated?: boolean }> {
    if (!this.xenditSecretKey) {
      throw new ServiceUnavailableException(
        'Xendit payment gateway is not configured (XENDIT_SECRET_KEY missing)',
      );
    }

    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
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
      throw new NotFoundException('Payment not found');
    }
    if (
      userRole !== UserRole.ADMIN &&
      payment.booking.customerId !== userId
    ) {
      throw new ForbiddenException(
        'You do not have permission to sync this payment',
      );
    }
    if (!payment.xenditInvoiceId) {
      throw new BadRequestException(
        'Payment does not have an associated Xendit invoice ID yet',
      );
    }

    const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;
    let invoice: XenditInvoiceApiResponse;

    try {
      const response = await fetch(
        `https://api.xendit.co/v2/invoices/${encodeURIComponent(payment.xenditInvoiceId)}`,
        {
          method: 'GET',
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(XENDIT_HTTP_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        this.logger.error(
          `Xendit get invoice failed for ${payment.xenditInvoiceId} with HTTP ${response.status}`,
        );
        throw new ServiceUnavailableException(
          'Failed to fetch invoice status from payment gateway',
        );
      }
      invoice = (await response.json()) as XenditInvoiceApiResponse;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new ServiceUnavailableException(
        'Payment gateway communication timed out or failed',
      );
    }

    if (
      invoice.id !== payment.xenditInvoiceId ||
      invoice.external_id !== payment.referenceId
    ) {
      throw new BadRequestException(
        'Xendit invoice reference mismatch during reconciliation',
      );
    }

    const normalized = invoice.status.toUpperCase();
    if (normalized === 'PENDING' && payment.status === GatewayPaymentStatus.PENDING) {
      return {
        payment: this.formatPaymentResponse(payment),
        synced: false,
      };
    }

    const result = await this.processInvoiceStatus(payment, {
      id: invoice.id,
      external_id: invoice.external_id,
      status: invoice.status,
      amount: invoice.amount ?? Number(payment.amount),
      paid_amount: invoice.paid_amount,
      paid_at: invoice.paid_at,
      payment_method: invoice.payment_method,
      payment_channel: invoice.payment_channel,
      currency: invoice.currency,
      expiry_date: invoice.expiry_date,
    });

    const latest = await this.prisma.payment.findUnique({
      where: { id: payment.id },
    });

    return {
      payment: this.formatPaymentResponse(latest ?? payment),
      synced: true,
      deduplicated: result.deduplicated,
    };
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

    const normalizedStatus = payload.status.toUpperCase();
    const idempotencyKey = `xendit:${payload.id}:${normalizedStatus}`;

    const existingEvent = await this.prisma.paymentWebhookEvent.findUnique({
      where: { idempotencyKey },
    });
    if (existingEvent?.processed) {
      return { received: true, deduplicated: true };
    }

    const webhookEvent = existingEvent
      ? existingEvent
      : await this.prisma.paymentWebhookEvent.create({
          data: {
            provider: 'XENDIT',
            idempotencyKey,
            eventType: `INVOICE_${normalizedStatus}`,
            externalId: payload.external_id,
            payload: this.sanitizeXenditPayload(payload),
          },
        });

    const payment = await this.prisma.payment.findFirst({
      where: {
        referenceId: payload.external_id,
        OR: [
          { xenditInvoiceId: payload.id },
          { xenditInvoiceId: null },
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
        where: { id: webhookEvent.id },
        data: {
          processed: true,
          processedAt: new Date(),
          errorMessage: 'Payment record not found',
        },
      });
      return { received: true };
    }

    try {
      const result = await this.processInvoiceStatus(
        payment,
        payload,
        webhookEvent.id,
      );
      return { received: true, deduplicated: result.deduplicated };
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 500) : 'Webhook processing failed';
      await this.prisma.paymentWebhookEvent.update({
        where: { id: webhookEvent.id },
        data: { errorMessage: message },
      });
      throw error;
    }
  }

  private async processInvoiceStatus(
    payment: Payment & {
      booking: {
        id: string;
        bookingCode: string;
        customerId: string;
        partnerId: string;
        status: BookingStatus;
        inventoryLocked: boolean;
        commissionRateSnapshot: Prisma.Decimal;
        commissionableAmount: Prisma.Decimal;
        commissionAmount: Prisma.Decimal;
        dpAmount: Prisma.Decimal;
        paidAmount: Prisma.Decimal;
        remainingAmount: Prisma.Decimal;
        currency: string;
        category: import('@prisma/client').ListingCategory;
        roomTypeId: string | null;
        tourDepartureId: string | null;
        vehicleId: string | null;
        checkInDate: Date | null;
        checkOutDate: Date | null;
        quantity: number;
        customer: { email: string; fullName: string };
        listing: { title: string };
      };
    },
    payload: XenditInvoiceWebhookPayload,
    webhookEventId?: string,
  ): Promise<{ deduplicated?: boolean }> {
    const normalizedStatus = payload.status.toUpperCase();
    const sanitizedRaw = this.sanitizeXenditPayload(payload);

    if (normalizedStatus === 'PAID' || normalizedStatus === 'SETTLED') {
      const paidAmountValue = Number(payload.paid_amount ?? payload.amount ?? 0);
      const expectedAmount = Number(payment.amount);
      if (!Number.isFinite(paidAmountValue) || paidAmountValue < expectedAmount) {
        throw new BadRequestException(
          `Paid amount (${paidAmountValue}) is less than expected DP (${expectedAmount})`,
        );
      }
      if (
        payload.currency &&
        payload.currency.toUpperCase() !== payment.currency.toUpperCase()
      ) {
        throw new BadRequestException(
          `Currency mismatch: expected ${payment.currency}, got ${payload.currency}`,
        );
      }

      const paidAt = payload.paid_at ? new Date(payload.paid_at) : new Date();

      const txResult = await this.prisma.$transaction(async (tx) => {
        const paymentClaim = await tx.payment.updateMany({
          where: {
            id: payment.id,
            status: {
              in: [
                GatewayPaymentStatus.PENDING,
                GatewayPaymentStatus.EXPIRED,
                GatewayPaymentStatus.FAILED,
              ],
            },
          },
          data: {
            status: GatewayPaymentStatus.PAID,
            xenditInvoiceId: payment.xenditInvoiceId ?? payload.id,
            paymentMethod:
              payload.payment_channel ?? payload.payment_method ?? 'XENDIT',
            paidAt,
            rawResponse: sanitizedRaw,
          },
        });

        if (paymentClaim.count !== 1) {
          if (webhookEventId) {
            await tx.paymentWebhookEvent.update({
              where: { id: webhookEventId },
              data: { processed: true, processedAt: new Date() },
            });
          }
          return { outcome: 'deduplicated' as const };
        }

        const booking = payment.booking;
        const nextPaymentStatus = booking.remainingAmount.lte(0)
          ? PaymentStatus.FULLY_PAID
          : PaymentStatus.PARTIALLY_PAID;
        const nextRemainingStatus = booking.remainingAmount.lte(0)
          ? RemainingPaymentStatus.WAIVED
          : RemainingPaymentStatus.DUE;

        // Atomic booking confirmation: ONLY if PENDING_PAYMENT and inventoryLocked is true
        const bookingClaim = await tx.booking.updateMany({
          where: {
            id: booking.id,
            status: BookingStatus.PENDING_PAYMENT,
            inventoryLocked: true,
          },
          data: {
            status: BookingStatus.CONFIRMED,
            confirmedAt: paidAt,
            paidAmount: booking.paidAmount.add(payment.amount),
            paymentStatus: nextPaymentStatus,
            remainingPaymentStatus: nextRemainingStatus,
          },
        });

        if (bookingClaim.count === 1) {
          await tx.bookingStatusHistory.create({
            data: {
              bookingId: booking.id,
              fromStatus: BookingStatus.PENDING_PAYMENT,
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

          if (webhookEventId) {
            await tx.paymentWebhookEvent.update({
              where: { id: webhookEventId },
              data: { processed: true, processedAt: new Date() },
            });
          }

          return { outcome: 'confirmed' as const };
        }

        // Late payment path: booking is EXPIRED / CANCELLED / otherwise no longer PENDING_PAYMENT
        const currentBooking = await tx.booking.findUnique({
          where: { id: booking.id },
          select: { status: true },
        });

        const existingLateRefund = await tx.refund.findFirst({
          where: {
            bookingId: booking.id,
            paymentId: payment.id,
            paymentSource: PaymentSource.PLATFORM,
          },
        });

        const refund =
          existingLateRefund ??
          (await tx.refund.create({
            data: {
              bookingId: booking.id,
              paymentId: payment.id,
              amount: payment.amount,
              paymentSource: PaymentSource.PLATFORM,
              refundResponsibleParty: PaymentSource.PLATFORM,
              status: RefundStatus.PENDING,
              reason: `Late DP payment received after booking status became ${currentBooking?.status ?? 'NON_PAYABLE'}`,
            },
          }));

        await this.auditService.log(
          {
            action: 'PAYMENT_RECEIVED_FOR_EXPIRED_BOOKING',
            entityType: 'Payment',
            entityId: payment.id,
            newValues: {
              bookingId: booking.id,
              bookingStatus: currentBooking?.status ?? null,
              xenditInvoiceId: payload.id,
              amount: payment.amount.toString(),
              paidAt: paidAt.toISOString(),
              refundId: refund.id,
            },
          },
          tx,
        );

        await this.notificationsService.create(
          {
            userId: booking.customerId,
            type: NotificationType.PAYMENT_LATE_REFUND_REQUIRED,
            title: 'Late Payment Received — Refund Queued',
            message: `DP payment for expired/cancelled booking ${booking.bookingCode} was received and queued for refund review.`,
            entityType: 'Booking',
            entityId: booking.id,
            eventKey: `payment-late-customer:${payment.id}`,
            data: { bookingCode: booking.bookingCode, refundId: refund.id },
          },
          tx,
        );

        await this.notificationsService.notifyAdmins(
          {
            type: NotificationType.PAYMENT_LATE_REFUND_REQUIRED,
            title: 'Late DP Payment Requires Refund',
            message: `Late DP payment for ${booking.bookingCode} (${booking.currency} ${payment.amount.toString()}) was received after booking became ${currentBooking?.status ?? 'NON_PAYABLE'}.`,
            entityType: 'Refund',
            entityId: refund.id,
            eventKey: `payment-late-admin:${payment.id}`,
            data: { bookingId: booking.id, refundId: refund.id },
          },
          tx,
        );

        if (webhookEventId) {
          await tx.paymentWebhookEvent.update({
            where: { id: webhookEventId },
            data: { processed: true, processedAt: new Date() },
          });
        }

        return { outcome: 'late_payment' as const };
      });

      if (txResult.outcome === 'deduplicated') {
        return { deduplicated: true };
      }

      if (txResult.outcome === 'confirmed') {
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
      }

      return {};
    }

    if (normalizedStatus === 'EXPIRED') {
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.updateMany({
          where: { id: payment.id, status: GatewayPaymentStatus.PENDING },
          data: {
            status: GatewayPaymentStatus.EXPIRED,
            rawResponse: sanitizedRaw,
          },
        });

        const bookingClaim = await tx.booking.updateMany({
          where: {
            id: payment.booking.id,
            status: BookingStatus.PENDING_PAYMENT,
          },
          data: {
            status: BookingStatus.EXPIRED,
            paymentStatus: PaymentStatus.DP_EXPIRED,
            inventoryLocked: false,
          },
        });

        if (bookingClaim.count === 1) {
          if (payment.booking.inventoryLocked) {
            await this.bookingsService.releaseBookingInventory(
              tx,
              payment.booking,
            );
          }
          await tx.bookingStatusHistory.create({
            data: {
              bookingId: payment.booking.id,
              fromStatus: BookingStatus.PENDING_PAYMENT,
              toStatus: BookingStatus.EXPIRED,
              reason: 'DP payment expired via Xendit',
            },
          });

          await this.notificationsService.create(
            {
              userId: payment.booking.customerId,
              type: NotificationType.PAYMENT_EXPIRED,
              title: 'DP Payment Expired',
              message: `Your DP payment invoice for booking ${payment.booking.bookingCode} has expired.`,
              entityType: 'Booking',
              entityId: payment.booking.id,
              eventKey: `payment-expired:${payment.id}`,
              data: { bookingCode: payment.booking.bookingCode },
            },
            tx,
          );
        }

        if (webhookEventId) {
          await tx.paymentWebhookEvent.update({
            where: { id: webhookEventId },
            data: { processed: true, processedAt: new Date() },
          });
        }
      });

      return {};
    }

    if (normalizedStatus === 'FAILED') {
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.updateMany({
          where: { id: payment.id, status: GatewayPaymentStatus.PENDING },
          data: {
            status: GatewayPaymentStatus.FAILED,
            rawResponse: sanitizedRaw,
          },
        });

        await tx.booking.updateMany({
          where: {
            id: payment.booking.id,
            status: BookingStatus.PENDING_PAYMENT,
            paymentStatus: PaymentStatus.DP_PENDING,
          },
          data: { paymentStatus: PaymentStatus.DP_FAILED },
        });

        await this.auditService.log(
          {
            action: 'PAYMENT_DP_FAILED',
            entityType: 'Payment',
            entityId: payment.id,
            newValues: {
              bookingId: payment.booking.id,
              xenditInvoiceId: payload.id,
            },
          },
          tx,
        );

        await this.notificationsService.create(
          {
            userId: payment.booking.customerId,
            type: NotificationType.PAYMENT_FAILED,
            title: 'DP Payment Failed',
            message: `Your DP payment for booking ${payment.booking.bookingCode} failed. Please retry before the deadline.`,
            entityType: 'Booking',
            entityId: payment.booking.id,
            eventKey: `payment-failed:${payment.id}`,
            data: { bookingCode: payment.booking.bookingCode },
          },
          tx,
        );

        if (webhookEventId) {
          await tx.paymentWebhookEvent.update({
            where: { id: webhookEventId },
            data: { processed: true, processedAt: new Date() },
          });
        }
      });

      return {};
    }

    if (webhookEventId) {
      await this.prisma.paymentWebhookEvent.update({
        where: { id: webhookEventId },
        data: { processed: true, processedAt: new Date() },
      });
    }

    return {};
  }
}
