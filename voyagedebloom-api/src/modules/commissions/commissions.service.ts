import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommissionStatus,
  LedgerEntryType,
  PartnerPaymentConfirmationStatus,
  PaymentStatus,
  Prisma,
  RemainingPaymentStatus,
} from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';

export const DEFAULT_COMMISSION_RATE = new Prisma.Decimal('0.1000');

export interface CommissionCalculationResult {
  commissionableAmount: Prisma.Decimal;
  commissionRateSnapshot: Prisma.Decimal;
  commissionAmount: Prisma.Decimal;
  partnerNetAmount: Prisma.Decimal;
}

@Injectable()
export class CommissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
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
    },
    paymentId: string,
  ): Promise<void> {
    await tx.commission.upsert({
      where: { bookingId: booking.id },
      update: {},
      create: {
        bookingId: booking.id,
        partnerId: booking.partnerId,
        commissionRateSnapshot: booking.commissionRateSnapshot,
        commissionBaseAmount: booking.commissionableAmount,
        commissionAmount: booking.commissionAmount,
        status: CommissionStatus.DUE,
      },
    });

    await tx.partnerLedgerEntry.createMany({
      data: [
        {
          partnerId: booking.partnerId,
          bookingId: booking.id,
          entryType: LedgerEntryType.DP_RECEIVED,
          referenceType: 'Payment',
          referenceId: paymentId,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: booking.dpAmount,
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
          description: `Platform commission (10%) obligation for booking ${booking.bookingCode}`,
        },
      ],
    });
  }

  async reportRemainingPayment(
    userId: string,
    bookingId: string,
    input: {
      amount: number;
      paymentMethod: string;
      paymentReference?: string;
      proofUrl?: string;
      notes?: string;
    },
  ) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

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

    return this.prisma.$transaction(async (tx) => {
      const confirmation = await tx.partnerPaymentConfirmation.create({
        data: {
          bookingId: booking.id,
          partnerId: partner.id,
          amount: new Prisma.Decimal(input.amount),
          paymentMethod: input.paymentMethod,
          paymentReference: input.paymentReference ?? null,
          proofUrl: input.proofUrl ?? null,
          notes: input.notes ?? null,
          status: PartnerPaymentConfirmationStatus.REPORTED,
        },
      });

      await tx.booking.update({
        where: { id: booking.id },
        data: { remainingPaymentStatus: RemainingPaymentStatus.REPORTED },
      });

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'REMAINING_PAYMENT_REPORTED',
          entityType: 'PartnerPaymentConfirmation',
          entityId: confirmation.id,
          newValues: { bookingId: booking.id, amount: input.amount },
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
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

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
        status: PartnerPaymentConfirmationStatus.REPORTED,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!confirmation) {
      throw new NotFoundException(
        'No reported remaining payment confirmation found to verify',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const verified = await tx.partnerPaymentConfirmation.update({
        where: { id: confirmation.id },
        data: {
          status: PartnerPaymentConfirmationStatus.VERIFIED,
          verifiedAt: new Date(),
          verifiedBy: userId,
        },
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

      await tx.partnerLedgerEntry.create({
        data: {
          partnerId: partner.id,
          bookingId: booking.id,
          entryType: LedgerEntryType.REMAINING_CONFIRMED,
          referenceType: 'PartnerPaymentConfirmation',
          referenceId: verified.id,
          debitAmount: new Prisma.Decimal(0),
          creditAmount: confirmation.amount,
          description: `Remaining payment verified by partner for booking ${booking.bookingCode}`,
        },
      });

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'REMAINING_PAYMENT_VERIFIED',
          entityType: 'PartnerPaymentConfirmation',
          entityId: verified.id,
          newValues: { bookingId: booking.id, amount: confirmation.amount.toString() },
        },
        tx,
      );

      return verified;
    });
  }

  async getPartnerFinanceSummary(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

    const [ledgerAgg, commissionDueAgg, commissionSettledAgg] =
      await Promise.all([
        this.prisma.partnerLedgerEntry.aggregate({
          where: { partnerId: partner.id },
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
      ]);

    const totalCredits = ledgerAgg._sum.creditAmount ?? new Prisma.Decimal(0);
    const totalDebits = ledgerAgg._sum.debitAmount ?? new Prisma.Decimal(0);

    return {
      partnerId: partner.id,
      totalCredits: totalCredits.toString(),
      totalDebits: totalDebits.toString(),
      netLedgerBalance: totalCredits.sub(totalDebits).toString(),
      commissionDue: (
        commissionDueAgg._sum.commissionAmount ?? new Prisma.Decimal(0)
      ).toString(),
      commissionSettled: (
        commissionSettledAgg._sum.commissionAmount ?? new Prisma.Decimal(0)
      ).toString(),
    };
  }

  async listPartnerCommissions(userId: string, query: PaginationQueryDto) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.commission.findMany({
        where: { partnerId: partner.id },
        include: {
          booking: {
            select: { bookingCode: true, status: true, createdAt: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.commission.count({ where: { partnerId: partner.id } }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listPartnerLedger(userId: string, query: PaginationQueryDto) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.partnerLedgerEntry.findMany({
        where: { partnerId: partner.id },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.partnerLedgerEntry.count({ where: { partnerId: partner.id } }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }
}
