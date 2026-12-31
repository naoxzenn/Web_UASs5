import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  ConfirmationType,
  DpType,
  ListingCategory,
  NotificationType,
  PartnerStatus,
  PartnerVerificationStatus,
  PaymentStatus,
  Prisma,
  PublicationStatus,
  RemainingPaymentStatus,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { generateBookingCode } from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CommissionsService } from '../commissions/commissions.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  BookingListQueryDto,
  CreateBookingDto,
} from './dto/booking.dto.js';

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
  private readonly logger = new Logger(BookingsService.name);
  private isExpiring = false;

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
        'Suspended or inactive partner cannot manage bookings',
      );
    }
    return partner;
  }

  private async claimBookingStatus(
    tx: Prisma.TransactionClient,
    bookingId: string,
    expectedStatus: BookingStatus,
    nextStatus: BookingStatus,
    data: Prisma.BookingUpdateManyMutationInput,
  ): Promise<void> {
    const result = await tx.booking.updateMany({
      where: { id: bookingId, status: expectedStatus },
      data: { status: nextStatus, ...data },
    });
    if (result.count !== 1) {
      throw new ConflictException(
        `Booking status changed concurrently (expected ${expectedStatus})`,
      );
    }
  }

  async createBooking(customerId: string, dto: CreateBookingDto) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listingId },
      include: {
        partner: true,
        location: true,
        cancellationPolicy: true,
        hotelProperty: true,
        tourPackage: true,
        vehicle: true,
      },
    });

    if (!listing || listing.publicationStatus !== PublicationStatus.PUBLISHED) {
      throw new NotFoundException('Published listing not found');
    }
    if (
      listing.partner.status !== PartnerStatus.ACTIVE ||
      listing.partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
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
      const serviceSnapshot: Record<string, unknown> = {
        listingTitle: listing.title,
        listingSlug: listing.slug,
        category: listing.category,
        partnerBusinessName: listing.partner.businessName,
        location: {
          city: listing.location.city,
          province: listing.location.province,
          address: listing.location.address,
        },
      };

      if (listing.category === ListingCategory.STAY) {
        if (!dto.roomTypeId || !dto.checkInDate || !dto.checkOutDate) {
          throw new BadRequestException(
            'roomTypeId, checkInDate, and checkOutDate are required for STAY bookings',
          );
        }
        const roomType = await tx.roomType.findUnique({
          where: { id: dto.roomTypeId },
        });
        if (
          !roomType ||
          !listing.hotelProperty ||
          roomType.hotelPropertyId !== listing.hotelProperty.id
        ) {
          throw new BadRequestException(
            'Selected roomTypeId does not belong to this STAY listing',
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
        serviceSnapshot.roomType = {
          id: roomType.id,
          name: roomType.name,
          maxGuests: roomType.maxGuests,
          accommodationType: listing.hotelProperty.accommodationType,
        };
      } else if (listing.category === ListingCategory.EXPLORE) {
        if (!dto.tourDepartureId) {
          throw new BadRequestException(
            'tourDepartureId is required for EXPLORE bookings',
          );
        }
        const departure = await tx.tourDeparture.findUnique({
          where: { id: dto.tourDepartureId },
        });
        if (
          !departure ||
          !listing.tourPackage ||
          departure.tourPackageId !== listing.tourPackage.id
        ) {
          throw new BadRequestException(
            'Selected tourDepartureId does not belong to this EXPLORE listing',
          );
        }
        checkInDate = departure.departureDate;
        subtotalAmount =
          await this.inventoryService.quoteAndOptionallyReserveTour(
            tx,
            dto.tourDepartureId,
            listing.basePrice,
            dto.quantity,
            isInstant,
          );
        serviceSnapshot.tourDeparture = {
          id: departure.id,
          departureDate: departure.departureDate.toISOString().slice(0, 10),
          startTime: departure.startTime,
          meetingPoint: listing.tourPackage.meetingPoint,
          tourType: listing.tourPackage.tourType,
        };
      } else {
        if (!dto.vehicleId || !dto.checkInDate || !dto.checkOutDate) {
          throw new BadRequestException(
            'vehicleId, checkInDate, and checkOutDate are required for MOVE bookings',
          );
        }
        if (!listing.vehicle || listing.vehicle.id !== dto.vehicleId) {
          throw new BadRequestException(
            'Selected vehicleId does not belong to this MOVE listing',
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
        serviceSnapshot.vehicle = {
          id: listing.vehicle.id,
          vehicleType: listing.vehicle.vehicleType,
          brand: listing.vehicle.brand,
          model: listing.vehicle.model,
          transmission: listing.vehicle.transmission,
          withDriver: listing.vehicle.withDriver,
        };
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
          serviceSnapshot: serviceSnapshot as Prisma.InputJsonValue,
          cancellationPolicySnapshot: listing.cancellationPolicy
            ? ({
                id: listing.cancellationPolicy.id,
                name: listing.cancellationPolicy.name,
                description: listing.cancellationPolicy.description,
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

  private buildBookingOrderBy(
    sortBy?: BookingListQueryDto['sortBy'],
  ): Prisma.BookingOrderByWithRelationInput {
    if (sortBy === 'oldest') return { createdAt: 'asc' };
    if (sortBy === 'check_in_asc') return { checkInDate: 'asc' };
    return { createdAt: 'desc' };
  }

  async listCustomerBookings(customerId: string, query: BookingListQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.BookingWhereInput = {
      customerId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: {
          listing: { select: { id: true, title: true, slug: true, category: true } },
          partner: { select: { id: true, businessName: true } },
        },
        orderBy: this.buildBookingOrderBy(query.sortBy),
        skip,
        take: query.limit,
      }),
      this.prisma.booking.count({ where }),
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

  private evaluateCancellationPolicy(booking: {
    paidAmount: Prisma.Decimal;
    checkInDate: Date | null;
    cancellationPolicySnapshot: Prisma.JsonValue | null;
  }) {
    if (booking.paidAmount.lte(0)) {
      return {
        dpPaid: false,
        estimatedRefundAmount: '0.00',
        policyApplied: 'NO_PAYMENT_YET',
      };
    }

    const policy = booking.cancellationPolicySnapshot as {
      freeCancelHoursBefore?: number;
      refundPercentage?: string;
    } | null;

    if (!policy) {
      return {
        dpPaid: true,
        estimatedRefundAmount: '0.00',
        policyApplied: 'NO_CANCELLATION_POLICY',
      };
    }

    const hoursBefore = policy.freeCancelHoursBefore ?? 0;
    const refundPct = new Prisma.Decimal(policy.refundPercentage ?? '0');
    const cutoffMs = booking.checkInDate
      ? booking.checkInDate.getTime() - hoursBefore * 60 * 60 * 1000
      : Number.MAX_SAFE_INTEGER;
    const eligible = Date.now() <= cutoffMs;
    const estimatedRefund = eligible
      ? booking.paidAmount
          .mul(refundPct)
          .div(100)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
      : new Prisma.Decimal(0);

    return {
      dpPaid: true,
      eligibleForPolicyRefund: eligible,
      refundPercentage: refundPct.toString(),
      estimatedRefundAmount: estimatedRefund.toString(),
      policyApplied: eligible ? 'WITHIN_FREE_CANCEL_WINDOW' : 'PAST_FREE_CANCEL_WINDOW',
    };
  }

  async cancelBookingByCustomer(
    customerId: string,
    bookingId: string,
    reason?: string,
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { partner: { select: { userId: true } } },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.customerId !== customerId) {
      throw new ForbiddenException('You do not own this booking');
    }

    const dpAlreadyPaid = booking.paidAmount.gt(0);
    const targetStatus = dpAlreadyPaid
      ? BookingStatus.CANCELLATION_REQUESTED
      : BookingStatus.CANCELLED;

    this.assertValidTransition(booking.status, targetStatus);
    const evaluation = this.evaluateCancellationPolicy(booking);
    const cancelReason = reason?.trim() || 'Cancelled by customer';

    return this.prisma.$transaction(async (tx) => {
      if (targetStatus === BookingStatus.CANCELLED && booking.inventoryLocked) {
        await this.releaseBookingInventory(tx, booking);
      }

      await this.claimBookingStatus(
        tx,
        booking.id,
        booking.status,
        targetStatus,
        {
          ...(targetStatus === BookingStatus.CANCELLED
            ? { cancelledAt: new Date(), inventoryLocked: false }
            : {}),
          cancellationReason: cancelReason,
        },
      );

      const updated = await tx.booking.findUnique({ where: { id: booking.id } });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: targetStatus,
          changedBy: customerId,
          reason: cancelReason,
          metadata: evaluation as Prisma.InputJsonValue,
        },
      });

      await this.auditService.log(
        {
          actorId: customerId,
          actorRole: 'CUSTOMER',
          action:
            targetStatus === BookingStatus.CANCELLED
              ? 'BOOKING_CANCELLED'
              : 'BOOKING_CANCELLATION_REQUESTED',
          entityType: 'Booking',
          entityId: booking.id,
          oldValues: { status: booking.status },
          newValues: { status: targetStatus, ...evaluation },
        },
        tx,
      );

      await this.notificationsService.create(
        {
          userId: booking.partner.userId,
          type:
            targetStatus === BookingStatus.CANCELLED
              ? NotificationType.BOOKING_CANCELLED
              : NotificationType.BOOKING_CANCELLATION_REQUESTED,
          title:
            targetStatus === BookingStatus.CANCELLED
              ? 'Booking Cancelled by Customer'
              : 'Booking Cancellation Requested',
          message: `Booking ${booking.bookingCode} status updated to ${targetStatus}.`,
          entityType: 'Booking',
          entityId: booking.id,
          eventKey: `booking-customer-cancel:${booking.id}:${targetStatus}`,
          data: { bookingCode: booking.bookingCode, reason: cancelReason },
        },
        tx,
      );

      return updated;
    });
  }

  async listPartnerBookings(userId: string, query: BookingListQueryDto) {
    const partner = await this.getActivePartnerByUserId(userId);
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.BookingWhereInput = {
      partnerId: partner.id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: {
          listing: { select: { id: true, title: true, category: true } },
          customer: {
            select: { id: true, fullName: true, email: true, phone: true },
          },
        },
        orderBy: this.buildBookingOrderBy(query.sortBy),
        skip,
        take: query.limit,
      }),
      this.prisma.booking.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getPartnerBookingDetail(userId: string, bookingId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        listing: { select: { id: true, title: true, slug: true, category: true } },
        customer: {
          select: { id: true, fullName: true, email: true, phone: true },
        },
        statusHistories: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking');
    }
    return booking;
  }

  async getPartnerPaymentSummary(userId: string, bookingId: string) {
    const booking = await this.getPartnerBookingDetail(userId, bookingId);
    return this.formatPaymentSummary(booking);
  }

  async acceptBookingRequest(userId: string, bookingId: string) {
    const partner = await this.getActivePartnerByUserId(userId);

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
    if (
      booking.partnerResponseDeadline &&
      booking.partnerResponseDeadline < new Date()
    ) {
      throw new BadRequestException('Partner response deadline has expired');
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

      await this.claimBookingStatus(
        tx,
        booking.id,
        BookingStatus.PENDING_CONFIRMATION,
        BookingStatus.PENDING_PAYMENT,
        {
          inventoryLocked: true,
          paymentDeadline: new Date(now.getTime() + REQUEST_PAYMENT_DEADLINE_MS),
        },
      );

      const next = await tx.booking.findUnique({ where: { id: booking.id } });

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

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'BOOKING_ACCEPTED',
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
    const partner = await this.getActivePartnerByUserId(userId);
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
    const rejectReason = reason?.trim() || 'Rejected by partner';

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.claimBookingStatus(
        tx,
        booking.id,
        BookingStatus.PENDING_CONFIRMATION,
        BookingStatus.REJECTED,
        {
          cancellationReason: rejectReason,
        },
      );

      const next = await tx.booking.findUnique({ where: { id: booking.id } });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: BookingStatus.REJECTED,
          changedBy: userId,
          reason: rejectReason,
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

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'BOOKING_REJECTED',
          entityType: 'Booking',
          entityId: booking.id,
          newValues: { reason: rejectReason },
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
      rejectReason,
    );

    return updated;
  }

  async transitionPartnerBookingStatus(
    userId: string,
    bookingId: string,
    targetStatus: BookingStatus,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { partner: { select: { userId: true } } },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this booking');
    }

    this.assertValidTransition(booking.status, targetStatus);

    return this.prisma.$transaction(async (tx) => {
      await this.claimBookingStatus(
        tx,
        booking.id,
        booking.status,
        targetStatus,
        {
          ...(targetStatus === BookingStatus.COMPLETED
            ? { completedAt: new Date() }
            : {}),
        },
      );

      const updated = await tx.booking.findUnique({ where: { id: booking.id } });

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: booking.status,
          toStatus: targetStatus,
          changedBy: userId,
        },
      });

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: `BOOKING_TRANSITION_${targetStatus}`,
          entityType: 'Booking',
          entityId: booking.id,
          oldValues: { status: booking.status },
          newValues: { status: targetStatus },
        },
        tx,
      );

      if (
        targetStatus === BookingStatus.IN_PROGRESS ||
        targetStatus === BookingStatus.COMPLETED
      ) {
        await this.notificationsService.create(
          {
            userId: booking.customerId,
            type:
              targetStatus === BookingStatus.IN_PROGRESS
                ? NotificationType.BOOKING_STARTED
                : NotificationType.BOOKING_COMPLETED,
            title:
              targetStatus === BookingStatus.IN_PROGRESS
                ? 'Your Booking Has Started'
                : 'Your Booking is Completed',
            message:
              targetStatus === BookingStatus.IN_PROGRESS
                ? `Your booking ${booking.bookingCode} is now IN_PROGRESS. Enjoy your journey!`
                : `Your booking ${booking.bookingCode} is COMPLETED. You can now leave a review!`,
            entityType: 'Booking',
            entityId: booking.id,
            eventKey: `booking-transition:${booking.id}:${targetStatus}`,
            data: { bookingCode: booking.bookingCode },
          },
          tx,
        );
      }

      return updated;
    });
  }

  async expireOverdueBookings(): Promise<{
    expiredConfirmationCount: number;
    expiredPaymentCount: number;
  }> {
    if (this.isExpiring) {
      return { expiredConfirmationCount: 0, expiredPaymentCount: 0 };
    }

    this.isExpiring = true;
    const now = new Date();
    let expiredConfirmationCount = 0;
    let expiredPaymentCount = 0;

    try {
      const overdueConfirmations = await this.prisma.booking.findMany({
        where: {
          status: BookingStatus.PENDING_CONFIRMATION,
          partnerResponseDeadline: { lt: now },
        },
        take: 100,
      });

      for (const b of overdueConfirmations) {
        try {
          const expired = await this.expireSingleBooking(
            b,
            BookingStatus.PENDING_CONFIRMATION,
            'Partner response deadline (12h) expired',
          );
          if (expired) expiredConfirmationCount++;
        } catch (err) {
          this.logger.error(
            `Failed to expire PENDING_CONFIRMATION booking ${b.id}`,
            err instanceof Error ? err.stack : String(err),
          );
        }
      }

      const overduePayments = await this.prisma.booking.findMany({
        where: {
          status: BookingStatus.PENDING_PAYMENT,
          paymentDeadline: { lt: now },
        },
        take: 100,
      });

      for (const b of overduePayments) {
        try {
          const expired = await this.expireSingleBooking(
            b,
            BookingStatus.PENDING_PAYMENT,
            'DP payment deadline expired',
          );
          if (expired) expiredPaymentCount++;
        } catch (err) {
          this.logger.error(
            `Failed to expire PENDING_PAYMENT booking ${b.id}`,
            err instanceof Error ? err.stack : String(err),
          );
        }
      }

      return { expiredConfirmationCount, expiredPaymentCount };
    } finally {
      this.isExpiring = false;
    }
  }

  private async expireSingleBooking(
    booking: {
      id: string;
      bookingCode: string;
      customerId: string;
      category: ListingCategory;
      roomTypeId: string | null;
      tourDepartureId: string | null;
      vehicleId: string | null;
      checkInDate: Date | null;
      checkOutDate: Date | null;
      quantity: number;
      inventoryLocked: boolean;
    },
    expectedStatus: BookingStatus,
    reason: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.booking.updateMany({
        where: { id: booking.id, status: expectedStatus },
        data: {
          status: BookingStatus.EXPIRED,
          inventoryLocked: false,
          ...(expectedStatus === BookingStatus.PENDING_PAYMENT
            ? { paymentStatus: PaymentStatus.DP_EXPIRED }
            : {}),
        },
      });
      if (claimed.count !== 1) {
        return false;
      }

      if (booking.inventoryLocked) {
        await this.releaseBookingInventory(tx, booking);
      }

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          fromStatus: expectedStatus,
          toStatus: BookingStatus.EXPIRED,
          reason,
        },
      });

      await this.notificationsService.create(
        {
          userId: booking.customerId,
          type: NotificationType.BOOKING_EXPIRED,
          title: 'Booking Expired',
          message: `Booking ${booking.bookingCode} has expired: ${reason}`,
          entityType: 'Booking',
          entityId: booking.id,
          eventKey: `booking-expired:${booking.id}`,
        },
        tx,
      );

      await this.auditService.log(
        {
          action: 'BOOKING_EXPIRED',
          entityType: 'Booking',
          entityId: booking.id,
          oldValues: { status: expectedStatus },
          newValues: { status: BookingStatus.EXPIRED, reason },
        },
        tx,
      );

      return true;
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
