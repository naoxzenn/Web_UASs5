import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  ConfirmationType,
  DpType,
  ListingCategory,
  NotificationType,
  PartnerStatus,
  PaymentStatus,
  Prisma,
  PublicationStatus,
  RemainingPaymentStatus,
} from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { generateBookingCode } from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CommissionsService } from '../commissions/commissions.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { CreateBookingDto } from './dto/booking.dto.js';

export const ALLOWED_BOOKING_TRANSITIONS: Record<BookingStatus, BookingStatus[]> =
  {
    [BookingStatus.PENDING_CONFIRMATION]: [
      BookingStatus.PENDING_PAYMENT,
      BookingStatus.REJECTED,
      BookingStatus.EXPIRED,
      BookingStatus.CANCELLED,
    ],
    [BookingStatus.PENDING_PAYMENT]: [
      BookingStatus.CONFIRMED,
      BookingStatus.EXPIRED,
      BookingStatus.CANCELLED,
    ],
    [BookingStatus.CONFIRMED]: [
      BookingStatus.IN_PROGRESS,
      BookingStatus.COMPLETED,
      BookingStatus.CANCELLATION_REQUESTED,
      BookingStatus.CANCELLED,
    ],
    [BookingStatus.IN_PROGRESS]: [
      BookingStatus.COMPLETED,
      BookingStatus.CANCELLATION_REQUESTED,
      BookingStatus.CANCELLED,
    ],
    [BookingStatus.CANCELLATION_REQUESTED]: [
      BookingStatus.CANCELLED,
      BookingStatus.CONFIRMED,
    ],
    [BookingStatus.COMPLETED]: [],
    [BookingStatus.REJECTED]: [],
    [BookingStatus.EXPIRED]: [],
    [BookingStatus.CANCELLED]: [],
  };

const INSTANT_PAYMENT_DEADLINE_MS = 30 * 60 * 1000;
const REQUEST_PARTNER_DEADLINE_MS = 12 * 60 * 60 * 1000;
const REQUEST_PAYMENT_DEADLINE_MS = 2 * 60 * 60 * 1000;

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly commissionsService: CommissionsService,
    private readonly notificationsService: NotificationsService,
    private readonly mailService: MailService,
    private readonly auditService: AuditService,
  ) {}

  assertValidTransition(from: BookingStatus, to: BookingStatus): void {
    const allowed = ALLOWED_BOOKING_TRANSITIONS[from] ?? [];
    if (!allowed.includes(to)) {
      throw new BadRequestException(
        `Invalid booking status transition from ${from} to ${to}`,
      );
    }
  }

  calculateDpAmount(
    dpType: DpType,
    dpValue: Prisma.Decimal,
    commissionableAmount: Prisma.Decimal,
  ): Prisma.Decimal {
    if (dpType === DpType.PERCENTAGE) {
      return commissionableAmount
        .mul(dpValue)
        .div(100)
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    }
    return dpValue.gt(commissionableAmount) ? commissionableAmount : dpValue;
  }

  async createBooking(customerId: string, dto: CreateBookingDto) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listingId },
      include: {
        partner: true,
        cancellationPolicy: true,
      },
    });

    if (!listing || listing.publicationStatus !== PublicationStatus.PUBLISHED) {
      throw new NotFoundException('Published listing not found');
    }
    if (listing.partner.status !== PartnerStatus.ACTIVE) {
      throw new BadRequestException('Partner is not currently active');
    }
    if (listing.partner.userId === customerId) {
      throw new BadRequestException('Partners cannot book their own listing');
    }

    const isInstant = listing.confirmationType === ConfirmationType.INSTANT;
    const now = new Date();
    const initialStatus = isInstant
      ? BookingStatus.PENDING_PAYMENT
      : BookingStatus.PENDING_CONFIRMATION;

    const booking = await this.prisma.$transaction(async (tx) => {
      let subtotalAmount: Prisma.Decimal;
      let checkInDate: Date | null = null;
      let checkOutDate: Date | null = null;

      if (listing.category === ListingCategory.STAY) {
        if (!dto.roomTypeId || !dto.checkInDate || !dto.checkOutDate) {
          throw new BadRequestException(
            'roomTypeId, checkInDate, and checkOutDate are required for STAY bookings',
          );
        }
        checkInDate = new Date(dto.checkInDate);
        checkOutDate = new Date(dto.checkOutDate);
        subtotalAmount =
          await this.inventoryService.quoteAndOptionallyReserveStay(
            tx,
            dto.roomTypeId,
            checkInDate,
            checkOutDate,
            dto.quantity,
            isInstant,
          );
      } else if (listing.category === ListingCategory.EXPLORE) {
        if (!dto.tourDepartureId) {
          throw new BadRequestException(
            'tourDepartureId is required for EXPLORE bookings',
          );
        }
        subtotalAmount =
          await this.inventoryService.quoteAndOptionallyReserveTour(
            tx,
            dto.tourDepartureId,
            listing.basePrice,
            dto.quantity,
            isInstant,
          );
      } else {
        if (!dto.vehicleId || !dto.checkInDate || !dto.checkOutDate) {
          throw new BadRequestException(
            'vehicleId, checkInDate, and checkOutDate are required for MOVE bookings',
          );
        }
        checkInDate = new Date(dto.checkInDate);
        checkOutDate = new Date(dto.checkOutDate);
        subtotalAmount =
          await this.inventoryService.quoteAndOptionallyReserveVehicle(
            tx,
            dto.vehicleId,
            checkInDate,
            checkOutDate,
            dto.quantity,
            isInstant,
          );
      }

      const discountAmount = new Prisma.Decimal(0);
      const commissionCalc = this.commissionsService.calculateCommission(
        subtotalAmount,
        discountAmount,
      );
      const dpAmount = this.calculateDpAmount(
        listing.dpType,
        listing.dpValue,
        commissionCalc.commissionableAmount,
      );
      const remainingAmount = commissionCalc.commissionableAmount.sub(dpAmount);

      const created = await tx.booking.create({
        data: {
          bookingCode: generateBookingCode(now),
          customerId,
          partnerId: listing.partnerId,
          listingId: listing.id,
          category: listing.category,
          roomTypeId: dto.roomTypeId ?? null,
          tourDepartureId: dto.tourDepartureId ?? null,
          vehicleId: dto.vehicleId ?? null,
          checkInDate,
          checkOutDate,
          quantity: dto.quantity,
          guestDetails: (dto.guestDetails ?? undefined) as
            | Prisma.InputJsonValue
            | undefined,
          specialRequests: dto.specialRequests ?? null,
          status: initialStatus,
          paymentStatus: PaymentStatus.UNPAID,
          remainingPaymentStatus: RemainingPaymentStatus.NOT_DUE,
          confirmationType: listing.confirmationType,
          inventoryLocked: isInstant,
          partnerResponseDeadline: isInstant
            ? null
            : new Date(now.getTime() + REQUEST_PARTNER_DEADLINE_MS),
          paymentDeadline: isInstant
            ? new Date(now.getTime() + INSTANT_PAYMENT_DEADLINE_MS)
            : null,
          subtotalAmount,
          discountAmount,
          commissionableAmount: commissionCalc.commissionableAmount,
          commissionRateSnapshot: commissionCalc.commissionRateSnapshot,
          commissionAmount: commissionCalc.commissionAmount,
          partnerNetAmount: commissionCalc.partnerNetAmount,
          dpAmount,
          paidAmount: new Prisma.Decimal(0),
          remainingAmount,
          currency: listing.currency,
          cancellationPolicySnapshot: listing.cancellationPolicy
            ? ({
                name: listing.cancellationPolicy.name,
                freeCancelHoursBefore:
                  listing.cancellationPolicy.freeCancelHoursBefore,
                refundPercentage:
                  listing.cancellationPolicy.refundPercentage.toString(),
              } as Prisma.InputJsonValue)
            : undefined,
        },
      });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: created.id,
          fromStatus: null,
          toStatus: initialStatus,
          changedBy: customerId,
          reason: 'Booking created',
        },
      });

      await this.notificationsService.create(
        {
          userId: listing.partner.userId,
          type: NotificationType.BOOKING_CREATED,
          title: 'New Booking Received',
          message: `New ${listing.confirmationType} booking ${created.bookingCode} for ${listing.title}`,
          entityType: 'Booking',
          entityId: created.id,
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: customerId,
          actorRole: 'CUSTOMER',
          action: 'BOOKING_CREATED',
          entityType: 'Booking',
          entityId: created.id,
          newValues: {
            bookingCode: created.bookingCode,
            status: created.status,
            dpAmount: created.dpAmount.toString(),
          },
        },
        tx,
      );

      return created;
    });

    await this.mailService.sendPartnerNewBookingNotification(
      listing.partner.operationalEmail,
      listing.partner.businessName,
      booking.bookingCode,
      listing.title,
      listing.confirmationType,
    );

    return booking;
  }

  async listCustomerBookings(customerId: string, query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where: { customerId },
        include: {
          listing: { select: { id: true, title: true, slug: true, category: true } },
          partner: { select: { id: true, businessName: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.booking.count({ where: { customerId } }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getBookingDetailForCustomer(customerId: string, bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        listing: { select: { id: true, title: true, slug: true, category: true } },
        partner: { select: { id: true, businessName: true, phone: true } },
        statusHistories: { orderBy: { createdAt: 'asc' } },
        payments: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.customerId !== customerId) {
      throw new ForbiddenException('You do not have access to this booking');
    }
    return booking;
  }

  async getCustomerPaymentSummary(customerId: string, bookingId: string) {
    const booking = await this.getBookingDetailForCustomer(customerId, bookingId);
    return this.formatPaymentSummary(booking);
  }

  async getCustomerPaymentHistory(customerId: string, bookingId: string) {
    const booking = await this.getBookingDetailForCustomer(customerId, bookingId);
    const confirmations = await this.prisma.partnerPaymentConfirmation.findMany({
      where: { bookingId: booking.id },
      orderBy: { createdAt: 'desc' },
    });
    return {
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      dpPayments: booking.payments,
      remainingPaymentConfirmations: confirmations,
    };
  }

  async getCustomerRemainingBalance(customerId: string, bookingId: string) {
    const booking = await this.getBookingDetailForCustomer(customerId, bookingId);
    return {
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      remainingAmount: booking.remainingAmount.toString(),
      remainingPaymentStatus: booking.remainingPaymentStatus,
      remainingDueAt: booking.remainingDueAt,
      currency: booking.currency,
    };
  }

  async cancelBookingByCustomer(
    customerId: string,
    bookingId: string,
    reason?: string,
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.customerId !== customerId) {
      throw new ForbiddenException('You do not own this booking');
    }

    this.assertValidTransition(booking.status, BookingStatus.CANCELLED);

    return this.prisma.$transaction(async (tx) => {
      if (booking.inventoryLocked) {
        await this.releaseBookingInventory(tx, booking);
      }

      const updated = await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.CANCELLED,
          cancelledAt: new Date(),
          cancellationReason: reason ?? 'Cancelled by customer',
          inventoryLocked: false,
        },
      });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: BookingStatus.CANCELLED,
          changedBy: customerId,
          reason: reason ?? 'Cancelled by customer',
        },
      });

      await this.auditService.log(
        {
          actorId: customerId,
          actorRole: 'CUSTOMER',
          action: 'BOOKING_CANCELLED',
          entityType: 'Booking',
          entityId: booking.id,
          oldValues: { status: booking.status },
          newValues: { status: BookingStatus.CANCELLED },
        },
        tx,
      );

      return updated;
    });
  }

  async listPartnerBookings(userId: string, query: PaginationQueryDto) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where: { partnerId: partner.id },
        include: {
          listing: { select: { id: true, title: true, category: true } },
          customer: { select: { id: true, fullName: true, email: true, phone: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.booking.count({ where: { partnerId: partner.id } }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getPartnerPaymentSummary(userId: string, bookingId: string) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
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
    return this.formatPaymentSummary(booking);
  }

  async acceptBookingRequest(userId: string, bookingId: string) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { listing: true, customer: true },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking');
    }

    this.assertValidTransition(booking.status, BookingStatus.PENDING_PAYMENT);

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!booking.inventoryLocked) {
        if (
          booking.category === ListingCategory.STAY &&
          booking.roomTypeId &&
          booking.checkInDate &&
          booking.checkOutDate
        ) {
          await this.inventoryService.quoteAndOptionallyReserveStay(
            tx,
            booking.roomTypeId,
            booking.checkInDate,
            booking.checkOutDate,
            booking.quantity,
            true,
          );
        } else if (
          booking.category === ListingCategory.EXPLORE &&
          booking.tourDepartureId
        ) {
          await this.inventoryService.quoteAndOptionallyReserveTour(
            tx,
            booking.tourDepartureId,
            booking.listing.basePrice,
            booking.quantity,
            true,
          );
        } else if (
          booking.category === ListingCategory.MOVE &&
          booking.vehicleId &&
          booking.checkInDate &&
          booking.checkOutDate
        ) {
          await this.inventoryService.quoteAndOptionallyReserveVehicle(
            tx,
            booking.vehicleId,
            booking.checkInDate,
            booking.checkOutDate,
            booking.quantity,
            true,
          );
        }
      }

      const next = await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.PENDING_PAYMENT,
          inventoryLocked: true,
          paymentDeadline: new Date(now.getTime() + REQUEST_PAYMENT_DEADLINE_MS),
        },
      });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: BookingStatus.PENDING_PAYMENT,
          changedBy: userId,
          reason: 'Partner accepted booking request',
        },
      });

      await this.notificationsService.create(
        {
          userId: booking.customerId,
          type: NotificationType.BOOKING_CONFIRMED,
          title: 'Booking Request Accepted',
          message: `Partner accepted booking ${booking.bookingCode}. Please pay DP within 2 hours.`,
          entityType: 'Booking',
          entityId: booking.id,
        },
        tx,
      );

      return next;
    });

    await this.mailService.sendBookingStatusNotification(
      booking.customer.email,
      booking.customer.fullName,
      booking.bookingCode,
      BookingStatus.PENDING_PAYMENT,
      'Partner accepted your request. Please complete your DP payment within 2 hours.',
    );

    return updated;
  }

  async rejectBookingRequest(
    userId: string,
    bookingId: string,
    reason?: string,
  ) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { customer: true },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking');
    }

    this.assertValidTransition(booking.status, BookingStatus.REJECTED);

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.REJECTED,
          cancellationReason: reason ?? 'Rejected by partner',
        },
      });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: BookingStatus.REJECTED,
          changedBy: userId,
          reason: reason ?? 'Rejected by partner',
        },
      });

      await this.notificationsService.create(
        {
          userId: booking.customerId,
          type: NotificationType.BOOKING_REJECTED,
          title: 'Booking Request Rejected',
          message: `Booking ${booking.bookingCode} was rejected by the partner.`,
          entityType: 'Booking',
          entityId: booking.id,
        },
        tx,
      );

      return next;
    });

    await this.mailService.sendBookingStatusNotification(
      booking.customer.email,
      booking.customer.fullName,
      booking.bookingCode,
      BookingStatus.REJECTED,
      reason,
    );

    return updated;
  }

  async transitionPartnerBookingStatus(
    userId: string,
    bookingId: string,
    targetStatus: BookingStatus,
  ) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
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

    this.assertValidTransition(booking.status, targetStatus);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: targetStatus,
          ...(targetStatus === BookingStatus.COMPLETED
            ? { completedAt: new Date() }
            : {}),
        },
      });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: targetStatus,
          changedBy: userId,
        },
      });

      return updated;
    });
  }

  async releaseBookingInventory(
    tx: Prisma.TransactionClient,
    booking: {
      category: ListingCategory;
      roomTypeId: string | null;
      tourDepartureId: string | null;
      vehicleId: string | null;
      checkInDate: Date | null;
      checkOutDate: Date | null;
      quantity: number;
    },
  ): Promise<void> {
    if (
      booking.category === ListingCategory.STAY &&
      booking.roomTypeId &&
      booking.checkInDate &&
      booking.checkOutDate
    ) {
      await this.inventoryService.releaseStayRooms(
        tx,
        booking.roomTypeId,
        booking.checkInDate,
        booking.checkOutDate,
        booking.quantity,
      );
    } else if (
      booking.category === ListingCategory.EXPLORE &&
      booking.tourDepartureId
    ) {
      await this.inventoryService.releaseTourDeparture(
        tx,
        booking.tourDepartureId,
        booking.quantity,
      );
    } else if (
      booking.category === ListingCategory.MOVE &&
      booking.vehicleId &&
      booking.checkInDate &&
      booking.checkOutDate
    ) {
      await this.inventoryService.releaseVehicleUnits(
        tx,
        booking.vehicleId,
        booking.checkInDate,
        booking.checkOutDate,
        booking.quantity,
      );
    }
  }

  private formatPaymentSummary(booking: {
    id: string;
    bookingCode: string;
    status: BookingStatus;
    paymentStatus: PaymentStatus;
    remainingPaymentStatus: RemainingPaymentStatus;
    subtotalAmount: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
    commissionableAmount: Prisma.Decimal;
    commissionRateSnapshot: Prisma.Decimal;
    commissionAmount: Prisma.Decimal;
    partnerNetAmount: Prisma.Decimal;
    dpAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    remainingAmount: Prisma.Decimal;
    currency: string;
    paymentDeadline: Date | null;
    remainingDueAt: Date | null;
  }) {
    return {
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      remainingPaymentStatus: booking.remainingPaymentStatus,
      currency: booking.currency,
      subtotalAmount: booking.subtotalAmount.toString(),
      discountAmount: booking.discountAmount.toString(),
      commissionableAmount: booking.commissionableAmount.toString(),
      commissionRateSnapshot: booking.commissionRateSnapshot.toString(),
      commissionAmount: booking.commissionAmount.toString(),
      partnerNetAmount: booking.partnerNetAmount.toString(),
      dpAmount: booking.dpAmount.toString(),
      paidAmount: booking.paidAmount.toString(),
      remainingAmount: booking.remainingAmount.toString(),
      paymentDeadline: booking.paymentDeadline,
      remainingDueAt: booking.remainingDueAt,
    };
  }
}
