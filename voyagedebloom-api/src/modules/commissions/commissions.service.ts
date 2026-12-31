import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommissionStatus,
  LedgerEntryType,
  NotificationType,
  PartnerPaymentConfirmationStatus,
  PartnerStatus,
  PartnerVerificationStatus,
  PaymentSource,
  PaymentStatus,
  Prisma,
  RemainingPaymentStatus,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  PartnerCommissionsQueryDto,
  PartnerLedgerQueryDto,
  ReportRemainingPaymentDto,
} from './dto/commission.dto.js';

export const DEFAULT_COMMISSION_RATE = new Prisma.Decimal('0.1000');

export interface CommissionCalculationResult {
  commissionableAmount: Prisma.Decimal;
  commissionRateSnapshot: Prisma.Decimal;
  commissionAmount: Prisma.Decimal;
  partnerNetAmount: Prisma.Decimal;
}

export interface CommissionAdjustmentInput {
  bookingId: string;
  refundId: string;
  refundAmount: Prisma.Decimal;
  paymentSource: PaymentSource;
  reason: string;
  actorId?: string | null;
}

@Injectable()
export class CommissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
  ) {}

  calculateCommission(
    subtotalAmount: Prisma.Decimal,
    discountAmount: Prisma.Decimal = new Prisma.Decimal(0),
    rate: Prisma.Decimal = DEFAULT_COMMISSION_RATE,
  ): CommissionCalculationResult {
    const commissionableAmount = subtotalAmount.sub(discountAmount);
    if (commissionableAmount.lt(0)) {
      throw new BadRequestException('Discount cannot exceed subtotal');
    }

    const commissionAmount = commissionableAmount
      .mul(rate)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const partnerNetAmount = commissionableAmount.sub(commissionAmount);

    return {
      commissionableAmount,
      commissionRateSnapshot: rate,
      commissionAmount,
      partnerNetAmount,
    };
  }

  private async getActivePartnerByUserId(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }
    if (
      partner.status !== PartnerStatus.ACTIVE ||
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      throw new ForbiddenException(
        'Suspended or inactive partner cannot perform financial operations',
      );
    }
    return partner;
  }

  /**
   * Idempotent recording of Commission (10% snapshot) and platform ledger entries
   * inside the same DB transaction as DP payment confirmation.
   */
  async recordDpAndCommissionOnPayment(
    tx: Prisma.TransactionClient,
    booking: {
      id: string;
      bookingCode: string;
      partnerId: string;
      commissionRateSnapshot: Prisma.Decimal;
      commissionableAmount: Prisma.Decimal;
      commissionAmount: Prisma.Decimal;
      dpAmount: Prisma.Decimal;
      currency?: string;
    },
    paymentId: string,
  ): Promise<void> {
    const currency = booking.currency ?? 'IDR';

    await tx.commission.upsert({
      where: { bookingId: booking.id },
      update: {},
      create: {
        bookingId: booking.id,
        partnerId: booking.partnerId,
        commissionRateSnapshot: booking.commissionRateSnapshot,
        commissionBaseAmount: booking.commissionableAmount,
        commissionAmount: booking.commissionAmount,
        currency,
        status: CommissionStatus.DUE,
      },
    });

    // Unique constraint on (entryType, referenceType, referenceId) guarantees idempotency
    await tx.partnerLedgerEntry.createMany({
      skipDuplicates: true,
      data: [
        {
          partnerId: booking.partnerId,
          bookingId: booking.id,
          entryType: LedgerEntryType.DP_RECEIVED,
          referenceType: 'Payment',
          referenceId: paymentId,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: booking.dpAmount,
          currency,
          description: `DP received via platform for booking ${booking.bookingCode}`,
        },
        {
          partnerId: booking.partnerId,
          bookingId: booking.id,
          entryType: LedgerEntryType.COMMISSION_CHARGED,
          referenceType: 'Booking',
          referenceId: booking.id,
          debitAmount: booking.commissionAmount,
          creditAmount: new Prisma.Decimal(0),
          currency,
          description: `Platform commission (10%) obligation for booking ${booking.bookingCode}`,
        },
      ],
    });
  }

  async reportRemainingPayment(
    userId: string,
    bookingId: string,
    input: ReportRemainingPaymentDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking');
    }
    if (booking.remainingAmount.lte(0)) {
      throw new BadRequestException('No remaining balance is due for this booking');
    }
    if (
      booking.remainingPaymentStatus !== RemainingPaymentStatus.DUE &&
      booking.remainingPaymentStatus !== RemainingPaymentStatus.OVERDUE
    ) {
      throw new BadRequestException(
        `Cannot report remaining payment when status is ${booking.remainingPaymentStatus}`,
      );
    }

    const reportedAmount = new Prisma.Decimal(input.amount).toDecimalPlaces(
      2,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    if (!reportedAmount.eq(booking.remainingAmount)) {
      throw new BadRequestException(
        `Reported amount (${reportedAmount.toString()}) must equal booking remainingAmount (${booking.remainingAmount.toString()})`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const existingActive = await tx.partnerPaymentConfirmation.findFirst({
        where: {
          bookingId: booking.id,
          status: {
            in: [
              PartnerPaymentConfirmationStatus.REPORTED,
              PartnerPaymentConfirmationStatus.VERIFIED,
            ],
          },
        },
      });
      if (existingActive) {
        throw new ConflictException(
          'Remaining payment has already been reported or verified for this booking',
        );
      }

      const bookingClaim = await tx.booking.updateMany({
        where: {
          id: booking.id,
          remainingPaymentStatus: {
            in: [RemainingPaymentStatus.DUE, RemainingPaymentStatus.OVERDUE],
          },
        },
        data: { remainingPaymentStatus: RemainingPaymentStatus.REPORTED },
      });
      if (bookingClaim.count !== 1) {
        throw new ConflictException(
          'Booking remaining payment status changed concurrently',
        );
      }

      const confirmation = await tx.partnerPaymentConfirmation.create({
        data: {
          bookingId: booking.id,
          partnerId: partner.id,
          amount: reportedAmount,
          paymentMethod: input.paymentMethod.trim(),
          paymentReference: input.paymentReference?.trim() ?? null,
          proofUrl: input.proofUrl ?? null,
          notes: input.notes?.trim() ?? null,
          status: PartnerPaymentConfirmationStatus.REPORTED,
        },
      });

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'REMAINING_PAYMENT_REPORTED',
          entityType: 'PartnerPaymentConfirmation',
          entityId: confirmation.id,
          newValues: {
            bookingId: booking.id,
            amount: reportedAmount.toString(),
          },
        },
        tx,
      );

      await this.notificationsService.create(
        {
          userId: booking.customerId,
          type: NotificationType.REMAINING_PAYMENT_REPORTED,
          title: 'Remaining Payment Reported',
          message: `Partner reported receipt of remaining payment (${booking.currency} ${reportedAmount.toString()}) for booking ${booking.bookingCode}.`,
          entityType: 'Booking',
          entityId: booking.id,
          eventKey: `remaining-reported:${confirmation.id}`,
          data: { bookingCode: booking.bookingCode, amount: reportedAmount.toString() },
        },
        tx,
      );

      return confirmation;
    });
  }

  async verifyRemainingPayment(
    userId: string,
    bookingId: string,
    confirmationId?: string,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking');
    }

    const confirmation = await this.prisma.partnerPaymentConfirmation.findFirst({
      where: {
        bookingId,
        partnerId: partner.id,
        ...(confirmationId ? { id: confirmationId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!confirmation) {
      throw new NotFoundException('Remaining payment confirmation not found');
    }
    if (confirmation.status !== PartnerPaymentConfirmationStatus.REPORTED) {
      throw new ConflictException(
        `Confirmation cannot be verified from status ${confirmation.status}`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.partnerPaymentConfirmation.updateMany({
        where: {
          id: confirmation.id,
          partnerId: partner.id,
          status: PartnerPaymentConfirmationStatus.REPORTED,
        },
        data: {
          status: PartnerPaymentConfirmationStatus.VERIFIED,
          verifiedAt: new Date(),
          verifiedBy: userId,
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException(
          'Remaining payment confirmation was already processed',
        );
      }

      const verified = await tx.partnerPaymentConfirmation.findUnique({
        where: { id: confirmation.id },
      });

      const newPaidAmount = booking.paidAmount.add(confirmation.amount);
      await tx.booking.update({
        where: { id: booking.id },
        data: {
          paidAmount: newPaidAmount,
          remainingPaymentStatus: RemainingPaymentStatus.VERIFIED,
          paymentStatus: PaymentStatus.FULLY_PAID,
        },
      });

      // Direct payment to partner does NOT enter platform cash; record 0/0 informational audit entry
      await tx.partnerLedgerEntry.createMany({
        skipDuplicates: true,
        data: [
          {
            partnerId: partner.id,
            bookingId: booking.id,
            entryType: LedgerEntryType.REMAINING_CONFIRMED,
            referenceType: 'PartnerPaymentConfirmation',
            referenceId: confirmation.id,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: new Prisma.Decimal(0),
            currency: booking.currency,
            description: `Direct remaining payment (${booking.currency} ${confirmation.amount.toString()}) verified by partner for booking ${booking.bookingCode}`,
          },
        ],
      });

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'REMAINING_PAYMENT_VERIFIED',
          entityType: 'PartnerPaymentConfirmation',
          entityId: confirmation.id,
          newValues: {
            bookingId: booking.id,
            amount: confirmation.amount.toString(),
          },
        },
        tx,
      );

      await this.notificationsService.create(
        {
          userId: booking.customerId,
          type: NotificationType.REMAINING_PAYMENT_VERIFIED,
          title: 'Remaining Payment Verified',
          message: `Your direct remaining payment (${booking.currency} ${confirmation.amount.toString()}) for booking ${booking.bookingCode} has been verified.`,
          entityType: 'Booking',
          entityId: booking.id,
          eventKey: `remaining-verified:${confirmation.id}`,
          data: {
            bookingCode: booking.bookingCode,
            amount: confirmation.amount.toString(),
          },
        },
        tx,
      );

      return verified;
    });
  }

  /**
   * Idempotent commission adjustment/reversal foundation for Refunds/Cancellations.
   * Only reverses platform ledger impact for refunds that actually affect platform DP/commission.
   */
  async adjustCommissionOnCancellationOrRefund(
    tx: Prisma.TransactionClient,
    input: CommissionAdjustmentInput,
  ): Promise<void> {
    const booking = await tx.booking.findUnique({
      where: { id: input.bookingId },
      include: { commission: true },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found for commission adjustment');
    }

    if (input.refundAmount.lt(0)) {
      throw new BadRequestException('Refund amount cannot be negative');
    }

    if (input.paymentSource === PaymentSource.PLATFORM && input.refundAmount.gt(0)) {
      await tx.partnerLedgerEntry.createMany({
        skipDuplicates: true,
        data: [
          {
            partnerId: booking.partnerId,
            bookingId: booking.id,
            entryType: LedgerEntryType.REFUND_DP,
            referenceType: 'Refund',
            referenceId: input.refundId,
            debitAmount: input.refundAmount,
            creditAmount: new Prisma.Decimal(0),
            currency: booking.currency,
            description: `Platform DP refund (${booking.currency} ${input.refundAmount.toString()}) for booking ${booking.bookingCode}: ${input.reason}`,
          },
        ],
      });
    } else if (
      input.paymentSource === PaymentSource.PARTNER &&
      input.refundAmount.gt(0)
    ) {
      // Direct partner refund does not alter platform cash balance (0/0 informational trace)
      await tx.partnerLedgerEntry.createMany({
        skipDuplicates: true,
        data: [
          {
            partnerId: booking.partnerId,
            bookingId: booking.id,
            entryType: LedgerEntryType.REFUND_REMAINING,
            referenceType: 'Refund',
            referenceId: input.refundId,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: new Prisma.Decimal(0),
            currency: booking.currency,
            description: `Partner direct refund (${booking.currency} ${input.refundAmount.toString()}) for booking ${booking.bookingCode}: ${input.reason}`,
          },
        ],
      });
    }

    const commission = booking.commission;
    if (
      !commission ||
      input.refundAmount.lte(0) ||
      booking.commissionableAmount.lte(0) ||
      commission.commissionAmount.lte(0)
    ) {
      return;
    }

    // Always calculate proportional reversal from original Booking.commissionAmount snapshot
    // and cap by remaining Commission.commissionAmount so sequential partial refunds sum cleanly to 100%
    const ratio = input.refundAmount.div(booking.commissionableAmount);
    const cappedRatio = ratio.gt(1) ? new Prisma.Decimal(1) : ratio;
    const rawReversal = booking.commissionAmount
      .mul(cappedRatio)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const actualReversal = rawReversal.gt(commission.commissionAmount)
      ? commission.commissionAmount
      : rawReversal;

    if (actualReversal.lte(0)) {
      return;
    }

    const remainingCommission = commission.commissionAmount.sub(actualReversal);
    const isFullWaive = remainingCommission.lte(0);
    const nextStatus = isFullWaive
      ? CommissionStatus.WAIVED
      : CommissionStatus.ADJUSTED;

    // Atomic idempotency claim via unique constraint (entryType, referenceType, referenceId)
    // Only the transaction that inserts count === 1 may reduce Commission.commissionAmount
    const ledgerInsert = await tx.partnerLedgerEntry.createMany({
      skipDuplicates: true,
      data: [
        {
          partnerId: booking.partnerId,
          bookingId: booking.id,
          entryType: LedgerEntryType.COMMISSION_ADJUSTED,
          referenceType: 'Refund',
          referenceId: input.refundId,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: actualReversal,
          currency: booking.currency,
          description: `Commission ${nextStatus.toLowerCase()} (${booking.currency} ${actualReversal.toString()}) for booking ${booking.bookingCode}`,
        },
      ],
    });

    if (ledgerInsert.count !== 1) {
      return;
    }

    await tx.commission.update({
      where: { id: commission.id },
      data: {
        status: nextStatus,
        commissionAmount: isFullWaive
          ? new Prisma.Decimal(0)
          : remainingCommission,
      },
    });

    await this.auditService.log(
      {
        actorId: input.actorId ?? null,
        actorRole: input.actorId ? 'ADMIN' : 'SYSTEM',
        action: 'COMMISSION_ADJUSTED',
        entityType: 'Commission',
        entityId: commission.id,
        oldValues: {
          status: commission.status,
          commissionAmount: commission.commissionAmount.toString(),
        },
        newValues: {
          status: nextStatus,
          reversalAmount: actualReversal.toString(),
          remainingCommission: remainingCommission.toString(),
          refundId: input.refundId,
        },
      },
      tx,
    );
  }

  async getPartnerFinanceSummary(userId: string) {
    const partner = await this.getActivePartnerByUserId(userId);

    const [
      platformLedgerAgg,
      commissionDueAgg,
      commissionSettledAgg,
      directConfirmedAgg,
    ] = await Promise.all([
      this.prisma.partnerLedgerEntry.aggregate({
        where: {
          partnerId: partner.id,
          entryType: {
            in: [
              LedgerEntryType.DP_RECEIVED,
              LedgerEntryType.COMMISSION_CHARGED,
              LedgerEntryType.COMMISSION_ADJUSTED,
              LedgerEntryType.REFUND_DP,
              LedgerEntryType.SETTLEMENT,
            ],
          },
        },
        _sum: { creditAmount: true, debitAmount: true },
      }),
      this.prisma.commission.aggregate({
        where: { partnerId: partner.id, status: CommissionStatus.DUE },
        _sum: { commissionAmount: true },
      }),
      this.prisma.commission.aggregate({
        where: { partnerId: partner.id, status: CommissionStatus.SETTLED },
        _sum: { commissionAmount: true },
      }),
      this.prisma.partnerPaymentConfirmation.aggregate({
        where: {
          partnerId: partner.id,
          status: PartnerPaymentConfirmationStatus.VERIFIED,
        },
        _sum: { amount: true },
      }),
    ]);

    const totalCredits =
      platformLedgerAgg._sum.creditAmount ?? new Prisma.Decimal(0);
    const totalDebits =
      platformLedgerAgg._sum.debitAmount ?? new Prisma.Decimal(0);

    return {
      partnerId: partner.id,
      currency: 'IDR',
      totalPlatformCredits: totalCredits.toString(),
      totalPlatformDebits: totalDebits.toString(),
      netLedgerBalance: totalCredits.sub(totalDebits).toString(),
      commissionDue: (
        commissionDueAgg._sum.commissionAmount ?? new Prisma.Decimal(0)
      ).toString(),
      commissionSettled: (
        commissionSettledAgg._sum.commissionAmount ?? new Prisma.Decimal(0)
      ).toString(),
      directPaymentsVerifiedTotal: (
        directConfirmedAgg._sum.amount ?? new Prisma.Decimal(0)
      ).toString(),
    };
  }

  async listPartnerCommissions(
    userId: string,
    query: PartnerCommissionsQueryDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);

    const where: Prisma.CommissionWhereInput = {
      partnerId: partner.id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
      ...(query.startDate || query.endDate
        ? {
            createdAt: {
              ...(query.startDate ? { gte: new Date(query.startDate) } : {}),
              ...(query.endDate ? { lte: new Date(query.endDate) } : {}),
            },
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.commission.findMany({
        where,
        include: {
          booking: {
            select: { bookingCode: true, status: true, createdAt: true },
          },
        },
        orderBy: { createdAt: query.sortBy === 'oldest' ? 'asc' : 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.commission.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listPartnerLedger(userId: string, query: PartnerLedgerQueryDto) {
    const partner = await this.getActivePartnerByUserId(userId);

    const where: Prisma.PartnerLedgerEntryWhereInput = {
      partnerId: partner.id,
      ...(query.entryType ? { entryType: query.entryType } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
      ...(query.startDate || query.endDate
        ? {
            createdAt: {
              ...(query.startDate ? { gte: new Date(query.startDate) } : {}),
              ...(query.endDate ? { lte: new Date(query.endDate) } : {}),
            },
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.partnerLedgerEntry.findMany({
        where,
        orderBy: { createdAt: query.sortBy === 'oldest' ? 'asc' : 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.partnerLedgerEntry.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }
}
