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
  PartnerPaymentConfirmationStatus,
  PartnerStatus,
  PartnerVerificationStatus,
  PaymentSource,
  PaymentStatus,
  Prisma,
  RefundStatus,
  RemainingPaymentStatus,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { safeCompare } from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { CommissionsService } from '../commissions/commissions.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  CreateRefundRequestDto,
  ProcessPlatformRefundDto,
  RefundListQueryDto,
  SubmitPartnerRefundProofDto,
  XenditRefundWebhookPayload,
} from './dto/refund.dto.js';

interface XenditRefundResponse {
  id: string;
  payment_request_id?: string;
  invoice_id?: string;
  reference_id?: string;
  amount?: number;
  currency?: string;
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED' | string;
  reason?: string;
  failure_code?: string;
}

const XENDIT_HTTP_TIMEOUT_MS = 10_000;
const REFUND_PROCESSING_LOCK_TTL_MS = 2 * 60 * 1000;

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);
  private readonly xenditSecretKey?: string;
  private readonly xenditWebhookToken?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly bookingsService: BookingsService,
    private readonly commissionsService: CommissionsService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
  ) {
    this.xenditSecretKey = this.configService.get<string>('xendit.secretKey');
    this.xenditWebhookToken = this.configService.get<string>(
      'xendit.webhookToken',
    );
  }

  private getRefundReferenceId(refundId: string): string {
    return `vdb-refund-${refundId}`;
  }

  private async getActivePartnerByUserId(userId: string) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }
    if (
      partner.status !== PartnerStatus.ACTIVE ||
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      throw new ForbiddenException(
        'Suspended or inactive partner cannot manage refunds',
      );
    }
    return partner;
  }

  async createCustomerRefundRequest(
    customerId: string,
    dto: CreateRefundRequestDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${dto.bookingId} FOR UPDATE`;

      const booking = await tx.booking.findUnique({
        where: { id: dto.bookingId },
        include: {
          partner: { select: { id: true, userId: true } },
          payments: {
            where: { status: GatewayPaymentStatus.PAID },
            orderBy: { paidAt: 'desc' },
          },
          partnerConfirmations: {
            where: { status: PartnerPaymentConfirmationStatus.VERIFIED },
          },
          refunds: true,
        },
      });

      if (!booking) {
        throw new NotFoundException('Booking not found');
      }
      if (booking.customerId !== customerId) {
        throw new ForbiddenException('You do not own this booking');
      }

      const eligibleBookingStatuses: BookingStatus[] = [
        BookingStatus.CONFIRMED,
        BookingStatus.IN_PROGRESS,
        BookingStatus.CANCELLATION_REQUESTED,
        BookingStatus.CANCELLED,
        BookingStatus.EXPIRED,
      ];
      if (!eligibleBookingStatuses.includes(booking.status)) {
        throw new BadRequestException(
          `Refund cannot be requested when booking status is ${booking.status}`,
        );
      }

      const activeOrDuplicate = booking.refunds.find(
        (r) =>
          r.paymentSource === dto.paymentSource &&
          r.status === RefundStatus.PENDING,
      );
      if (activeOrDuplicate) {
        throw new ConflictException(
          `A pending ${dto.paymentSource} refund already exists for this booking`,
        );
      }

      const alreadyRefundedForSource = booking.refunds
        .filter(
          (r) =>
            r.paymentSource === dto.paymentSource &&
            r.status === RefundStatus.PROCESSED,
        )
        .reduce((acc, r) => acc.add(r.amount), new Prisma.Decimal(0));

      let maxPaidForSource: Prisma.Decimal;
      let linkedPaymentId: string | null = null;

      if (dto.paymentSource === PaymentSource.PLATFORM) {
        maxPaidForSource = booking.payments.reduce(
          (acc, p) => acc.add(p.amount),
          new Prisma.Decimal(0),
        );
        linkedPaymentId = booking.payments[0]?.id ?? null;
      } else {
        maxPaidForSource = booking.partnerConfirmations.reduce(
          (acc, c) => acc.add(c.amount),
          new Prisma.Decimal(0),
        );
      }

      const remainingRefundable = maxPaidForSource.sub(alreadyRefundedForSource);
      if (remainingRefundable.lte(0)) {
        throw new BadRequestException(
          `No refundable ${dto.paymentSource} balance available for this booking`,
        );
      }

      const requestedAmount =
        dto.amount !== undefined
          ? new Prisma.Decimal(dto.amount).toDecimalPlaces(
              2,
              Prisma.Decimal.ROUND_HALF_UP,
            )
          : remainingRefundable;

      if (requestedAmount.lte(0) || requestedAmount.gt(remainingRefundable)) {
        throw new BadRequestException(
          `Requested refund amount (${requestedAmount.toString()}) exceeds refundable ${dto.paymentSource} balance (${remainingRefundable.toString()})`,
        );
      }

      const refund = await tx.refund.create({
        data: {
          bookingId: booking.id,
          paymentId: linkedPaymentId,
          amount: requestedAmount,
          paymentSource: dto.paymentSource,
          refundResponsibleParty: dto.paymentSource,
          status: RefundStatus.PENDING,
          reason: dto.reason.trim(),
        },
      });

      if (booking.paymentStatus !== PaymentStatus.REFUND_PENDING) {
        await tx.booking.update({
          where: { id: booking.id },
          data: { paymentStatus: PaymentStatus.REFUND_PENDING },
        });
      }

      await this.notificationsService.create(
        {
          userId:
            dto.paymentSource === PaymentSource.PARTNER
              ? booking.partner.userId
              : customerId,
          type: NotificationType.REFUND_REQUESTED,
          title: 'Refund Request Submitted',
          message: `Refund request of ${booking.currency} ${requestedAmount.toString()} (${dto.paymentSource}) created for booking ${booking.bookingCode}.`,
          entityType: 'Refund',
          entityId: refund.id,
          eventKey: `refund-requested:${refund.id}`,
          data: {
            bookingCode: booking.bookingCode,
            amount: requestedAmount.toString(),
            paymentSource: dto.paymentSource,
          },
        },
        tx,
      );

      await this.notificationsService.notifyAdmins(
        {
          type: NotificationType.REFUND_REQUESTED,
          title: 'New Refund Request Requires Action',
          message: `Refund request of ${booking.currency} ${requestedAmount.toString()} (${dto.paymentSource}) for booking ${booking.bookingCode} is pending review.`,
          entityType: 'Refund',
          entityId: refund.id,
          eventKey: `refund-requested:${refund.id}`,
          data: {
            bookingId: booking.id,
            bookingCode: booking.bookingCode,
            paymentSource: dto.paymentSource,
          },
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: customerId,
          actorRole: 'CUSTOMER',
          action: 'REFUND_REQUESTED',
          entityType: 'Refund',
          entityId: refund.id,
          newValues: {
            bookingId: booking.id,
            paymentSource: dto.paymentSource,
            amount: requestedAmount.toString(),
          },
        },
        tx,
      );

      return refund;
    });
  }

  async listCustomerRefunds(customerId: string, query: RefundListQueryDto) {
    const where: Prisma.RefundWhereInput = {
      booking: { customerId },
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentSource ? { paymentSource: query.paymentSource } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        include: {
          booking: {
            select: {
              id: true,
              bookingCode: true,
              status: true,
              currency: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.refund.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getCustomerRefundDetail(customerId: string, refundId: string) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: {
        booking: {
          select: {
            id: true,
            bookingCode: true,
            customerId: true,
            status: true,
            currency: true,
          },
        },
      },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.booking.customerId !== customerId) {
      throw new ForbiddenException('You do not have access to this refund');
    }
    return refund;
  }

  async listPartnerRefunds(userId: string, query: RefundListQueryDto) {
    const partner = await this.getActivePartnerByUserId(userId);

    const where: Prisma.RefundWhereInput = {
      booking: { partnerId: partner.id },
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentSource ? { paymentSource: query.paymentSource } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        include: {
          booking: {
            select: {
              id: true,
              bookingCode: true,
              status: true,
              currency: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.refund.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listAdminRefunds(query: RefundListQueryDto) {
    const where: Prisma.RefundWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentSource ? { paymentSource: query.paymentSource } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        include: {
          booking: {
            select: {
              id: true,
              bookingCode: true,
              status: true,
              paymentStatus: true,
              currency: true,
              partner: { select: { id: true, businessName: true } },
              customer: { select: { id: true, fullName: true, email: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.refund.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async processPlatformRefund(
    adminId: string,
    refundId: string,
    dto: ProcessPlatformRefundDto,
  ) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: {
        payment: true,
        booking: {
          include: {
            payments: {
              where: { status: GatewayPaymentStatus.PAID },
              orderBy: { paidAt: 'desc' },
            },
          },
        },
      },
    });

    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.paymentSource !== PaymentSource.PLATFORM) {
      throw new BadRequestException(
        'Only PLATFORM refunds can be processed via platform/Xendit',
      );
    }
    if (refund.status !== RefundStatus.PENDING) {
      throw new ConflictException(
        `Refund cannot be processed from status ${refund.status}`,
      );
    }

    const payment = refund.payment ?? refund.booking.payments[0];
    if (!payment || payment.status !== GatewayPaymentStatus.PAID) {
      throw new BadRequestException(
        'No PAID platform DP payment found for this refund',
      );
    }

    const existingProcessedSum = await this.prisma.refund.aggregate({
      where: {
        bookingId: refund.bookingId,
        paymentSource: PaymentSource.PLATFORM,
        status: RefundStatus.PROCESSED,
      },
      _sum: { amount: true },
    });
    const alreadyRefunded =
      existingProcessedSum._sum.amount ?? new Prisma.Decimal(0);
    if (alreadyRefunded.add(refund.amount).gt(payment.amount)) {
      throw new BadRequestException(
        'Refund amount exceeds remaining refundable platform DP payment',
      );
    }

    const mode = dto.mode ?? 'XENDIT_API';

    if (mode === 'MANUAL') {
      if (!dto.externalRefundId && !dto.proofUrl) {
        throw new BadRequestException(
          'externalRefundId or proofUrl is required for MANUAL platform refund confirmation',
        );
      }
      return this.finalizeProcessedRefund(adminId, refund.id, {
        externalRefundId: dto.externalRefundId ?? refund.externalRefundId,
        proofUrl: dto.proofUrl ?? refund.proofUrl,
        notes: dto.notes,
      });
    }

    if (!this.xenditSecretKey) {
      throw new ServiceUnavailableException(
        'XENDIT_SECRET_KEY is not configured; use MANUAL mode after processing via Xendit Dashboard',
      );
    }

    if (!payment.xenditInvoiceId) {
      throw new BadRequestException('Payment does not have a Xendit invoice ID');
    }

    // Atomic claim before any external Xendit HTTP call (no DB transaction held during HTTP)
    const lockTimestamp = new Date();
    const staleBefore = new Date(
      lockTimestamp.getTime() - REFUND_PROCESSING_LOCK_TTL_MS,
    );
    const claim = await this.prisma.refund.updateMany({
      where: {
        id: refund.id,
        status: RefundStatus.PENDING,
        paymentSource: PaymentSource.PLATFORM,
        OR: [
          { processingStartedAt: null },
          { processingStartedAt: { lt: staleBefore } },
        ],
      },
      data: {
        processingStartedAt: lockTimestamp,
        processedBy: adminId,
      },
    });
    if (claim.count !== 1) {
      throw new ConflictException(
        'Refund is currently being processed by another request or is no longer PENDING',
      );
    }

    try {
      // If an externalRefundId already exists from a previous attempt, reconcile it instead of creating a second refund
      if (refund.externalRefundId) {
        return await this.reconcileXenditRefund(
          adminId,
          refund.id,
          refund.externalRefundId,
        );
      }

      const referenceId = this.getRefundReferenceId(refund.id);
      const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;

      // Pre-check Xendit by stable reference_id before issuing a new POST /refunds
      // Throws ServiceUnavailableException if lookup fails so we never issue a duplicate POST blindly
      const existingExternal = await this.lookupXenditRefundByReference(
        authHeader,
        referenceId,
      );
      if (existingExternal) {
        return await this.applyXenditRefundGatewayState(
          adminId,
          refund.id,
          existingExternal,
        );
      }

      let xenditRes: XenditRefundResponse;
      try {
        const response = await fetch('https://api.xendit.co/refunds', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
            'Idempotency-Key': referenceId,
          },
          signal: AbortSignal.timeout(XENDIT_HTTP_TIMEOUT_MS),
          body: JSON.stringify({
            reference_id: referenceId,
            invoice_id: payment.xenditInvoiceId,
            amount: Number(refund.amount),
            currency: refund.booking.currency,
            reason: 'REQUESTED_BY_CUSTOMER',
          }),
        });

        if (!response.ok) {
          const status = response.status;
          this.logger.error(
            `Xendit refund API failed for refund ${refund.id} with HTTP ${status}`,
          );
          await this.markRefundFailed(
            adminId,
            refund.id,
            `Xendit refund API rejected with HTTP ${status}`,
            `HTTP_${status}`,
          );
          throw new ServiceUnavailableException(
            `Xendit refund API rejected request (HTTP ${status}). If channel requires manual dashboard refund, process in Xendit Dashboard and use mode=MANUAL.`,
          );
        }

        xenditRes = (await response.json()) as XenditRefundResponse;
      } catch (error) {
        if (error instanceof ServiceUnavailableException) {
          throw error;
        }
        // Ambiguous timeout/network error: keep PENDING and log for safe reconciliation
        await this.auditService.log({
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'REFUND_GATEWAY_TIMEOUT',
          entityType: 'Refund',
          entityId: refund.id,
          newValues: {
            referenceId,
            message:
              error instanceof Error ? error.message.slice(0, 300) : 'Timeout',
          },
        });
        throw new ServiceUnavailableException(
          'Xendit refund request timed out; refund remains PENDING for safe reconciliation',
        );
      }

      return await this.applyXenditRefundGatewayState(
        adminId,
        refund.id,
        xenditRes,
      );
    } finally {
      await this.releaseProcessingClaim(refund.id, lockTimestamp);
    }
  }

  async reconcilePlatformRefund(adminId: string, refundId: string) {
    if (!this.xenditSecretKey) {
      throw new ServiceUnavailableException('XENDIT_SECRET_KEY is not configured');
    }

    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.paymentSource !== PaymentSource.PLATFORM) {
      throw new BadRequestException('Only PLATFORM refunds can be reconciled with Xendit');
    }
    if (refund.status === RefundStatus.PROCESSED || refund.status === RefundStatus.REJECTED) {
      return refund;
    }

    if (refund.externalRefundId) {
      return this.reconcileXenditRefund(adminId, refund.id, refund.externalRefundId);
    }

    const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;
    const found = await this.lookupXenditRefundByReference(
      authHeader,
      this.getRefundReferenceId(refund.id),
    );
    if (!found) {
      return {
        reconciled: false,
        status: refund.status,
        message: 'No external refund record found yet in Xendit for this reference_id',
      };
    }

    return this.applyXenditRefundGatewayState(adminId, refund.id, found);
  }

  async retryFailedPlatformRefund(adminId: string, refundId: string) {
    if (!this.xenditSecretKey) {
      throw new ServiceUnavailableException('XENDIT_SECRET_KEY is not configured');
    }

    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.paymentSource !== PaymentSource.PLATFORM) {
      throw new BadRequestException('Only PLATFORM refunds can be retried via Xendit');
    }
    if (refund.status !== RefundStatus.FAILED) {
      throw new ConflictException(
        `Only FAILED refunds can be retried (current status: ${refund.status})`,
      );
    }

    // Reconcile external gateway state first before transitioning FAILED -> PENDING
    const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;
    const referenceId = this.getRefundReferenceId(refund.id);
    const activeExternal = refund.externalRefundId
      ? await this.fetchXenditRefundById(authHeader, refund.externalRefundId)
      : await this.lookupXenditRefundByReference(authHeader, referenceId);

    // Atomic claim FAILED -> PENDING so two admins cannot retry simultaneously
    const claim = await this.prisma.refund.updateMany({
      where: { id: refundId, status: RefundStatus.FAILED },
      data: {
        status: RefundStatus.PENDING,
        processingStartedAt: null,
      },
    });
    if (claim.count !== 1) {
      throw new ConflictException('Refund retry was already claimed concurrently');
    }

    if (
      activeExternal &&
      activeExternal.status.toUpperCase() !== 'FAILED'
    ) {
      await this.auditService.log({
        actorId: adminId,
        actorRole: 'ADMIN',
        action: 'REFUND_RETRY_RECONCILED_EXISTING',
        entityType: 'Refund',
        entityId: refundId,
        newValues: {
          externalRefundId: activeExternal.id,
          gatewayStatus: activeExternal.status,
        },
      });
      return this.applyXenditRefundGatewayState(
        adminId,
        refundId,
        activeExternal,
      );
    }

    await this.auditService.log({
      actorId: adminId,
      actorRole: 'ADMIN',
      action: 'REFUND_RETRY_INITIATED',
      entityType: 'Refund',
      entityId: refundId,
    });

    return this.processPlatformRefund(adminId, refundId, { mode: 'XENDIT_API' });
  }

  async handleXenditRefundWebhook(
    callbackToken: string | undefined,
    payload: XenditRefundWebhookPayload,
  ): Promise<{ received: true; deduplicated?: boolean }> {
    if (!this.xenditWebhookToken) {
      throw new ServiceUnavailableException('XENDIT_WEBHOOK_TOKEN is not configured');
    }
    if (!callbackToken || !safeCompare(callbackToken, this.xenditWebhookToken)) {
      throw new UnauthorizedException('Invalid Xendit webhook callback token');
    }

    const data = payload.data;
    const extRefundId = data?.refund_id ?? data?.id;
    const refId = data?.reference_id;
    const gwStatus = (data?.status ?? '').toUpperCase();

    if (!extRefundId || !gwStatus) {
      throw new BadRequestException('Invalid Xendit refund webhook payload');
    }

    const idempotencyKey = `xendit-refund:${extRefundId}:${gwStatus}`;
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
            eventType: payload.event ?? `REFUND_${gwStatus}`,
            externalId: refId ?? extRefundId,
            payload: {
              event: payload.event ?? null,
              refund_id: extRefundId,
              reference_id: refId ?? null,
              status: gwStatus,
              amount: data?.amount ?? null,
              currency: data?.currency ?? null,
            },
          },
        });

    const parsedRefundId = refId?.startsWith('vdb-refund-')
      ? refId.slice('vdb-refund-'.length)
      : null;

    const refund = await this.prisma.refund.findFirst({
      where: {
        paymentSource: PaymentSource.PLATFORM,
        OR: [
          { externalRefundId: extRefundId },
          ...(parsedRefundId ? [{ id: parsedRefundId }] : []),
        ],
      },
    });

    if (!refund) {
      await this.prisma.paymentWebhookEvent.update({
        where: { id: webhookEvent.id },
        data: {
          processed: true,
          processedAt: new Date(),
          errorMessage: 'Matching PLATFORM refund record not found',
        },
      });
      return { received: true };
    }

    try {
      if (refund.status === RefundStatus.PENDING) {
        await this.applyXenditRefundGatewayState(null, refund.id, {
          id: extRefundId,
          reference_id: refId,
          amount: data?.amount,
          currency: data?.currency,
          status: gwStatus,
          failure_code: data?.failure_code,
        });
      }

      await this.prisma.paymentWebhookEvent.update({
        where: { id: webhookEvent.id },
        data: {
          processed: true,
          processedAt: new Date(),
          errorMessage: null,
        },
      });

      return { received: true };
    } catch (error) {
      await this.prisma.paymentWebhookEvent.update({
        where: { id: webhookEvent.id },
        data: {
          errorMessage:
            error instanceof Error
              ? error.message.slice(0, 500)
              : 'Webhook processing failed',
        },
      });
      throw error;
    }
  }

  private async releaseProcessingClaim(
    refundId: string,
    lockTimestamp: Date,
  ): Promise<void> {
    await this.prisma.refund.updateMany({
      where: {
        id: refundId,
        status: RefundStatus.PENDING,
        processingStartedAt: lockTimestamp,
      },
      data: { processingStartedAt: null },
    });
  }

  private rethrowIfExternalRefundConflict(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(
        'This externalRefundId is already associated with another refund',
      );
    }
    throw error;
  }

  private async fetchXenditRefundById(
    authHeader: string,
    externalRefundId: string,
  ): Promise<XenditRefundResponse> {
    let response: Response;
    try {
      response = await fetch(
        `https://api.xendit.co/refunds/${encodeURIComponent(externalRefundId)}`,
        {
          method: 'GET',
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(XENDIT_HTTP_TIMEOUT_MS),
        },
      );
    } catch (error) {
      throw new ServiceUnavailableException(
        `Unable to reach Xendit to reconcile refund ${externalRefundId}: ${
          error instanceof Error ? error.message : 'Network error'
        }`,
      );
    }

    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Unable to reconcile Xendit refund ${externalRefundId} (HTTP ${response.status})`,
      );
    }

    try {
      return (await response.json()) as XenditRefundResponse;
    } catch {
      throw new ServiceUnavailableException(
        `Invalid JSON response from Xendit while reconciling refund ${externalRefundId}`,
      );
    }
  }

  private async lookupXenditRefundByReference(
    authHeader: string,
    referenceId: string,
  ): Promise<XenditRefundResponse | null> {
    let response: Response;
    try {
      response = await fetch(
        `https://api.xendit.co/refunds?reference_id=${encodeURIComponent(referenceId)}`,
        {
          method: 'GET',
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(XENDIT_HTTP_TIMEOUT_MS),
        },
      );
    } catch (error) {
      throw new ServiceUnavailableException(
        `Xendit refund lookup failed for reference ${referenceId}: ${
          error instanceof Error ? error.message : 'Network error'
        }`,
      );
    }

    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Xendit refund lookup failed for reference ${referenceId} (HTTP ${response.status})`,
      );
    }

    let body: XenditRefundResponse[] | { data?: XenditRefundResponse[] };
    try {
      body = (await response.json()) as
        | XenditRefundResponse[]
        | { data?: XenditRefundResponse[] };
    } catch {
      throw new ServiceUnavailableException(
        `Invalid JSON response from Xendit refund lookup for reference ${referenceId}`,
      );
    }

    const list = Array.isArray(body) ? body : (body.data ?? []);
    return (
      list.find(
        (item) =>
          item.reference_id === referenceId &&
          item.status.toUpperCase() !== 'FAILED',
      ) ?? null
    );
  }

  private async applyXenditRefundGatewayState(
    adminId: string | null,
    refundId: string,
    xenditRes: XenditRefundResponse,
  ) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { booking: { select: { id: true, currency: true } } },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.paymentSource !== PaymentSource.PLATFORM) {
      throw new BadRequestException(
        'Only PLATFORM refunds can be updated from Xendit gateway state',
      );
    }

    const gwStatus = xenditRes.status.toUpperCase();
    const hasValidAmount =
      typeof xenditRes.amount === 'number' &&
      Number.isFinite(xenditRes.amount) &&
      xenditRes.amount > 0;
    const hasValidCurrency =
      typeof xenditRes.currency === 'string' &&
      xenditRes.currency.trim().length > 0;

    if (!hasValidAmount || !hasValidCurrency) {
      await this.auditService.log({
        actorId: adminId,
        actorRole: adminId ? 'ADMIN' : 'SYSTEM',
        action: 'REFUND_GATEWAY_VALIDATION_FAILED',
        entityType: 'Refund',
        entityId: refundId,
        newValues: {
          reason: 'Missing or invalid gateway amount/currency',
          gatewayStatus: gwStatus,
          externalRefundId: xenditRes.id,
          gatewayAmount: xenditRes.amount ?? null,
          gatewayCurrency: xenditRes.currency ?? null,
          expectedAmount: refund.amount.toString(),
          expectedCurrency: refund.booking.currency,
        },
      });
      throw new BadRequestException(
        'Xendit refund payload is missing valid amount or currency',
      );
    }

    const gatewayAmount = new Prisma.Decimal(xenditRes.amount!);
    const gatewayCurrency = xenditRes.currency!.trim().toUpperCase();
    const expectedCurrency = refund.booking.currency.trim().toUpperCase();

    if (!gatewayAmount.eq(refund.amount) || gatewayCurrency !== expectedCurrency) {
      await this.auditService.log({
        actorId: adminId,
        actorRole: adminId ? 'ADMIN' : 'SYSTEM',
        action: 'REFUND_GATEWAY_VALIDATION_FAILED',
        entityType: 'Refund',
        entityId: refundId,
        newValues: {
          reason: 'Gateway amount or currency mismatch',
          gatewayStatus: gwStatus,
          externalRefundId: xenditRes.id,
          gatewayAmount: gatewayAmount.toString(),
          gatewayCurrency,
          expectedAmount: refund.amount.toString(),
          expectedCurrency,
        },
      });
      throw new BadRequestException(
        `Xendit refund amount/currency mismatch (expected ${refund.amount.toString()} ${expectedCurrency}, got ${gatewayAmount.toString()} ${gatewayCurrency})`,
      );
    }

    if (gwStatus === 'SUCCEEDED') {
      return this.finalizeProcessedRefund(adminId ?? 'SYSTEM', refundId, {
        externalRefundId: xenditRes.id,
      });
    }

    if (gwStatus === 'FAILED') {
      const failureCode = xenditRes.failure_code?.trim() || 'GATEWAY_FAILED';
      return this.markRefundFailed(
        adminId,
        refundId,
        `Xendit reported refund as FAILED (${failureCode})`,
        failureCode,
        xenditRes.id,
      );
    }

    let updated;
    try {
      updated = await this.prisma.refund.update({
        where: { id: refundId },
        data: {
          externalRefundId: xenditRes.id,
          processingStartedAt: null,
          ...(adminId ? { processedBy: adminId } : {}),
        },
      });
    } catch (error) {
      this.rethrowIfExternalRefundConflict(error);
    }

    await this.auditService.log({
      actorId: adminId,
      actorRole: adminId ? 'ADMIN' : 'SYSTEM',
      action: 'REFUND_PROCESSING_PENDING_GATEWAY',
      entityType: 'Refund',
      entityId: refundId,
      newValues: { externalRefundId: xenditRes.id, gatewayStatus: gwStatus },
    });

    return updated;
  }

  private async reconcileXenditRefund(
    adminId: string,
    refundId: string,
    externalRefundId: string,
  ) {
    const authHeader = `Basic ${Buffer.from(`${this.xenditSecretKey}:`).toString('base64')}`;
    const xenditRes = await this.fetchXenditRefundById(
      authHeader,
      externalRefundId,
    );
    return this.applyXenditRefundGatewayState(adminId, refundId, xenditRes);
  }

  async submitPartnerRefundProof(
    userId: string,
    refundId: string,
    dto: SubmitPartnerRefundProofDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { booking: true },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking refund');
    }
    if (refund.paymentSource !== PaymentSource.PARTNER) {
      throw new BadRequestException(
        'Partner proof submission is only valid for PARTNER refunds',
      );
    }
    if (refund.status !== RefundStatus.PENDING) {
      throw new ConflictException(
        `Cannot submit proof when refund status is ${refund.status}`,
      );
    }

    let updated;
    try {
      updated = await this.prisma.refund.update({
        where: { id: refund.id },
        data: {
          proofUrl: dto.proofUrl,
          ...(dto.externalRefundId !== undefined
            ? { externalRefundId: dto.externalRefundId.trim() }
            : {}),
        },
      });
    } catch (error) {
      this.rethrowIfExternalRefundConflict(error);
    }

    await this.auditService.log({
      actorId: userId,
      actorRole: 'PARTNER',
      action: 'PARTNER_REFUND_PROOF_SUBMITTED',
      entityType: 'Refund',
      entityId: refund.id,
      newValues: { proofUrl: dto.proofUrl },
    });

    return updated;
  }

  async verifyPartnerRefund(
    adminId: string,
    refundId: string,
    notes?: string,
  ) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.paymentSource !== PaymentSource.PARTNER) {
      throw new BadRequestException(
        'Only PARTNER refunds can be verified through this endpoint',
      );
    }
    if (!refund.proofUrl) {
      throw new BadRequestException(
        'Partner must submit proofUrl before admin verification',
      );
    }

    return this.finalizeProcessedRefund(adminId, refundId, {
      proofUrl: refund.proofUrl,
      notes,
    });
  }

  async rejectRefund(adminId: string, refundId: string, reason: string) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { booking: true },
    });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    if (refund.status !== RefundStatus.PENDING) {
      throw new ConflictException(
        `Refund cannot be rejected from status ${refund.status}`,
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.refund.updateMany({
        where: { id: refundId, status: RefundStatus.PENDING },
        data: {
          status: RefundStatus.REJECTED,
          processedBy: adminId,
          processedAt: new Date(),
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException('Refund was already processed concurrently');
      }

      const updated = await tx.refund.findUnique({ where: { id: refundId } });

      // Restore booking paymentStatus if no other pending refunds remain
      const otherPending = await tx.refund.count({
        where: {
          bookingId: refund.bookingId,
          status: RefundStatus.PENDING,
          id: { not: refundId },
        },
      });
      if (
        otherPending === 0 &&
        refund.booking.paymentStatus === PaymentStatus.REFUND_PENDING
      ) {
        const restoredStatus =
          refund.booking.remainingPaymentStatus === RemainingPaymentStatus.VERIFIED
            ? PaymentStatus.FULLY_PAID
            : refund.booking.paidAmount.gt(0)
              ? PaymentStatus.PARTIALLY_PAID
              : PaymentStatus.UNPAID;
        await tx.booking.update({
          where: { id: refund.bookingId },
          data: { paymentStatus: restoredStatus },
        });
      }

      await this.notificationsService.create(
        {
          userId: refund.booking.customerId,
          type: NotificationType.REFUND_REJECTED,
          title: 'Refund Request Rejected',
          message: `Your refund request for booking ${refund.booking.bookingCode} was rejected: ${reason.trim()}`,
          entityType: 'Refund',
          entityId: refund.id,
          eventKey: `refund-rejected:${refund.id}`,
          data: { bookingCode: refund.booking.bookingCode, reason: reason.trim() },
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'REFUND_REJECTED',
          entityType: 'Refund',
          entityId: refund.id,
          newValues: { reason: reason.trim() },
        },
        tx,
      );

      return updated;
    });

    const customer = await this.prisma.user.findUnique({
      where: { id: refund.booking.customerId },
      select: { email: true, fullName: true },
    });
    if (customer) {
      await this.mailService.sendRefundStatusNotification(
        customer.email,
        customer.fullName,
        refund.booking.bookingCode,
        refund.amount.toString(),
        refund.booking.currency,
        'REJECTED',
        reason.trim(),
      );
    }

    return result;
  }

  private async markRefundFailed(
    adminId: string | null,
    refundId: string,
    reason: string,
    failureCode?: string,
    externalRefundId?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      try {
        await tx.refund.updateMany({
          where: { id: refundId, status: RefundStatus.PENDING },
          data: {
            status: RefundStatus.FAILED,
            processingStartedAt: null,
            failureReason: reason,
            ...(failureCode ? { failureCode } : {}),
            ...(externalRefundId ? { externalRefundId } : {}),
            ...(adminId ? { processedBy: adminId } : {}),
            processedAt: new Date(),
          },
        });
      } catch (error) {
        this.rethrowIfExternalRefundConflict(error);
      }

      const updated = await tx.refund.findUnique({
        where: { id: refundId },
        include: { booking: { select: { bookingCode: true, customerId: true } } },
      });
      if (updated) {
        await this.notificationsService.notifyAdmins(
          {
            type: NotificationType.REFUND_FAILED,
            title: 'Refund Processing Failed',
            message: `Refund ${refundId} for booking ${updated.booking.bookingCode} failed: ${reason}`,
            entityType: 'Refund',
            entityId: refundId,
            eventKey: `refund-failed:${refundId}:${failureCode ?? 'ERR'}`,
            data: {
              bookingCode: updated.booking.bookingCode,
              failureCode: failureCode ?? null,
            },
          },
          tx,
        );

        await this.auditService.log(
          {
            actorId: adminId,
            actorRole: adminId ? 'ADMIN' : 'SYSTEM',
            action: 'REFUND_FAILED',
            entityType: 'Refund',
            entityId: refundId,
            newValues: {
              reason,
              ...(failureCode ? { failureCode } : {}),
              ...(externalRefundId ? { externalRefundId } : {}),
            },
          },
          tx,
        );
      }
      return updated;
    });
  }

  private async finalizeProcessedRefund(
    adminId: string,
    refundId: string,
    meta: {
      externalRefundId?: string | null;
      proofUrl?: string | null;
      notes?: string;
    },
  ) {
    const actorId = adminId === 'SYSTEM' ? null : adminId;
    return this.prisma.$transaction(async (tx) => {
      let claim: Prisma.BatchPayload;
      try {
        claim = await tx.refund.updateMany({
          where: { id: refundId, status: RefundStatus.PENDING },
          data: {
            status: RefundStatus.PROCESSED,
            processingStartedAt: null,
            ...(actorId ? { processedBy: actorId } : {}),
            processedAt: new Date(),
            ...(meta.externalRefundId !== undefined
              ? { externalRefundId: meta.externalRefundId }
              : {}),
            ...(meta.proofUrl !== undefined ? { proofUrl: meta.proofUrl } : {}),
          },
        });
      } catch (error) {
        this.rethrowIfExternalRefundConflict(error);
      }

      if (claim.count !== 1) {
        throw new ConflictException('Refund was already processed concurrently');
      }

      const refund = await tx.refund.findUnique({
        where: { id: refundId },
        include: {
          booking: true,
          payment: true,
        },
      });
      if (!refund) {
        throw new NotFoundException('Refund not found');
      }

      const booking = refund.booking;

      // Adjust commission & record ledger entry idempotently
      await this.commissionsService.adjustCommissionOnCancellationOrRefund(tx, {
        bookingId: booking.id,
        refundId: refund.id,
        refundAmount: refund.amount,
        paymentSource: refund.paymentSource,
        reason: meta.notes?.trim() || refund.reason,
        actorId,
      });

      // Compute total processed refunds vs total actual paid funds across both sources
      const [totalProcessedAgg, paidPlatformAgg, paidPartnerAgg] =
        await Promise.all([
          tx.refund.aggregate({
            where: { bookingId: booking.id, status: RefundStatus.PROCESSED },
            _sum: { amount: true },
          }),
          tx.payment.aggregate({
            where: { bookingId: booking.id, status: GatewayPaymentStatus.PAID },
            _sum: { amount: true },
          }),
          tx.partnerPaymentConfirmation.aggregate({
            where: {
              bookingId: booking.id,
              status: PartnerPaymentConfirmationStatus.VERIFIED,
            },
            _sum: { amount: true },
          }),
        ]);

      const totalRefunded =
        totalProcessedAgg._sum.amount ?? new Prisma.Decimal(0);
      const totalActualPaid = (
        paidPlatformAgg._sum.amount ?? new Prisma.Decimal(0)
      ).add(paidPartnerAgg._sum.amount ?? new Prisma.Decimal(0));

      const newPaidAmount = booking.paidAmount.sub(refund.amount).lt(0)
        ? new Prisma.Decimal(0)
        : booking.paidAmount.sub(refund.amount);

      const isFullRefund =
        totalActualPaid.gt(0) && totalRefunded.gte(totalActualPaid);
      const nextPaymentStatus = isFullRefund
        ? PaymentStatus.REFUNDED
        : PaymentStatus.PARTIALLY_REFUNDED;

      // Update GatewayPaymentStatus to REFUNDED if entire platform DP was refunded
      if (refund.paymentSource === PaymentSource.PLATFORM && refund.payment) {
        const platformRefundAgg = await tx.refund.aggregate({
          where: {
            paymentId: refund.payment.id,
            paymentSource: PaymentSource.PLATFORM,
            status: RefundStatus.PROCESSED,
          },
          _sum: { amount: true },
        });
        const platformRefunded =
          platformRefundAgg._sum.amount ?? new Prisma.Decimal(0);
        if (platformRefunded.gte(refund.payment.amount)) {
          await tx.payment.update({
            where: { id: refund.payment.id },
            data: { status: GatewayPaymentStatus.REFUNDED },
          });
        }
      }

      // Only cancel active booking when customer explicitly requested cancellation OR refund is full
      const shouldCancelBooking =
        booking.status === BookingStatus.CANCELLATION_REQUESTED ||
        (isFullRefund &&
          (booking.status === BookingStatus.CONFIRMED ||
            booking.status === BookingStatus.IN_PROGRESS));

      if (shouldCancelBooking) {
        const bookingClaim = await tx.booking.updateMany({
          where: {
            id: booking.id,
            status: booking.status,
          },
          data: {
            status: BookingStatus.CANCELLED,
            cancelledAt: booking.cancelledAt ?? new Date(),
            inventoryLocked: false,
            paidAmount: newPaidAmount,
            paymentStatus: nextPaymentStatus,
          },
        });
        if (bookingClaim.count === 1) {
          if (booking.inventoryLocked) {
            await this.bookingsService.releaseBookingInventory(tx, booking);
          }
          await tx.bookingStatusHistory.create({
            data: {
              bookingId: booking.id,
              fromStatus: booking.status,
              toStatus: BookingStatus.CANCELLED,
              changedBy: actorId,
              reason: `Refund ${refund.id} processed (${refund.paymentSource})`,
            },
          });
        }
      } else {
        // Partial compensation on active booking or already EXPIRED/CANCELLED booking
        await tx.booking.update({
          where: { id: booking.id },
          data: {
            paidAmount: newPaidAmount,
            paymentStatus: nextPaymentStatus,
          },
        });
      }

      await this.notificationsService.create(
        {
          userId: booking.customerId,
          type: NotificationType.REFUND_PROCESSED,
          title: 'Refund Processed',
          message: `Your refund of ${booking.currency} ${refund.amount.toString()} for booking ${booking.bookingCode} has been processed.`,
          entityType: 'Refund',
          entityId: refund.id,
          eventKey: `refund-processed:${refund.id}`,
          data: {
            bookingCode: booking.bookingCode,
            amount: refund.amount.toString(),
          },
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId,
          actorRole: actorId ? 'ADMIN' : 'SYSTEM',
          action: 'REFUND_PROCESSED',
          entityType: 'Refund',
          entityId: refund.id,
          newValues: {
            bookingId: booking.id,
            paymentSource: refund.paymentSource,
            amount: refund.amount.toString(),
            totalRefunded: totalRefunded.toString(),
            paymentStatus: nextPaymentStatus,
          },
        },
        tx,
      );

      return refund;
    });
  }
}
