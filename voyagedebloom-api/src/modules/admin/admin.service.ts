import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommissionStatus,
  LedgerEntryType,
  NotificationType,
  PartnerApplicationStatus,
  PartnerStatus,
  PartnerVerificationStatus,
  Prisma,
  PublicationStatus,
  UserRole,
} from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PartnersService } from '../partners/partners.service.js';
import type {
  AdminBookingsQueryDto,
  AdminCommissionsQueryDto,
  AdminLedgerQueryDto,
  AdminListingsQueryDto,
  ModerateListingDto,
  ReviewPartnerApplicationDto,
  UpdateUserStatusDto,
} from './dto/admin.dto.js';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partnersService: PartnersService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
  ) {}

  async getDashboardStats() {
    const [
      totalUsers,
      totalPartners,
      pendingPartnerApplications,
      totalListings,
      pendingListings,
      totalBookings,
      dpRevenueAgg,
      commissionDueAgg,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.partner.count(),
      this.prisma.partnerApplication.count({
        where: { status: PartnerApplicationStatus.PENDING },
      }),
      this.prisma.listing.count(),
      this.prisma.listing.count({
        where: { publicationStatus: PublicationStatus.PENDING_REVIEW },
      }),
      this.prisma.booking.count(),
      this.prisma.payment.aggregate({
        where: { status: 'PAID' },
        _sum: { amount: true },
      }),
      this.prisma.commission.aggregate({
        where: { status: CommissionStatus.DUE },
        _sum: { commissionAmount: true },
      }),
    ]);

    return {
      users: { total: totalUsers },
      partners: {
        total: totalPartners,
        pendingApplications: pendingPartnerApplications,
      },
      listings: {
        total: totalListings,
        pendingReview: pendingListings,
      },
      bookings: { total: totalBookings },
      finance: {
        totalDpCollected: (
          dpRevenueAgg._sum.amount ?? new Prisma.Decimal(0)
        ).toString(),
        totalCommissionDue: (
          commissionDueAgg._sum.commissionAmount ?? new Prisma.Decimal(0)
        ).toString(),
      },
    };
  }

  async listUsers(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        select: {
          id: true,
          email: true,
          fullName: true,
          phone: true,
          role: true,
          status: true,
          emailVerifiedAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.user.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async updateUserStatus(
    adminId: string,
    targetUserId: string,
    dto: UpdateUserStatusDto,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: {
        status: dto.status,
        ...(dto.role ? { role: dto.role } : {}),
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        status: true,
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRole: 'ADMIN',
      action: 'ADMIN_USER_UPDATED',
      entityType: 'User',
      entityId: targetUserId,
      oldValues: { status: user.status, role: user.role },
      newValues: { status: updated.status, role: updated.role },
    });

    return updated;
  }

  async listPartnerApplications(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.partnerApplication.findMany({
        include: {
          user: { select: { id: true, email: true, fullName: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.partnerApplication.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getPartnerApplicationDetail(applicationId: string) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { id: applicationId },
      include: {
        user: {
          select: { id: true, email: true, fullName: true, role: true, status: true },
        },
      },
    });
    if (!application) {
      throw new NotFoundException('Partner application not found');
    }
    return application;
  }

  async reviewPartnerApplication(
    adminId: string,
    applicationId: string,
    dto: ReviewPartnerApplicationDto,
  ) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { id: applicationId },
    });
    if (!application) {
      throw new NotFoundException('Partner application not found');
    }
    if (application.status !== PartnerApplicationStatus.PENDING) {
      throw new ConflictException('Application has already been reviewed');
    }

    if (!dto.approved) {
      const reason = dto.rejectionReason?.trim() || 'Application rejected';
      const rejected = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.partnerApplication.updateMany({
          where: {
            id: applicationId,
            status: PartnerApplicationStatus.PENDING,
          },
          data: {
            status: PartnerApplicationStatus.REJECTED,
            reviewedBy: adminId,
            reviewedAt: new Date(),
            rejectionReason: reason,
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictException('Application has already been reviewed');
        }

        const updated = await tx.partnerApplication.findUnique({
          where: { id: applicationId },
        });

        await this.notificationsService.create(
          {
            userId: application.userId,
            type: NotificationType.PARTNER_REJECTED,
            title: 'Partner Application Rejected',
            message: reason,
            entityType: 'PartnerApplication',
            entityId: applicationId,
          },
          tx,
        );

        await this.auditService.log(
          {
            actorId: adminId,
            actorRole: 'ADMIN',
            action: 'PARTNER_APPLICATION_REJECTED',
            entityType: 'PartnerApplication',
            entityId: applicationId,
            newValues: { rejectionReason: reason },
          },
          tx,
        );

        return updated;
      });
      return rejected;
    }

    const slug = await this.partnersService.generateUniqueSlug(
      application.businessName,
    );

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.partnerApplication.updateMany({
        where: {
          id: applicationId,
          status: PartnerApplicationStatus.PENDING,
        },
        data: {
          status: PartnerApplicationStatus.APPROVED,
          reviewedBy: adminId,
          reviewedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('Application has already been reviewed');
      }

      const partner = await tx.partner.create({
        data: {
          userId: application.userId,
          businessName: application.businessName,
          slug,
          businessType: application.businessType,
          contactPerson: application.contactPerson,
          operationalEmail: application.operationalEmail,
          phone: application.phone,
          address: application.address,
          city: application.city,
          province: application.province,
          country: application.country,
          taxId: application.taxId,
          description: application.description,
          verificationStatus: PartnerVerificationStatus.VERIFIED,
          status: PartnerStatus.ACTIVE,
        },
      });

      await tx.user.update({
        where: { id: application.userId },
        data: { role: UserRole.PARTNER },
      });

      await this.notificationsService.create(
        {
          userId: application.userId,
          type: NotificationType.PARTNER_APPROVED,
          title: 'Partner Application Approved',
          message: `Congratulations! ${partner.businessName} is now an approved Voyage de Bloom partner.`,
          entityType: 'Partner',
          entityId: partner.id,
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'PARTNER_APPLICATION_APPROVED',
          entityType: 'Partner',
          entityId: partner.id,
        },
        tx,
      );

      return partner;
    });
  }

  async listListings(query: AdminListingsQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.ListingWhereInput = {
      ...(query.category ? { category: query.category } : {}),
      ...(query.publicationStatus
        ? { publicationStatus: query.publicationStatus }
        : {}),
      ...(query.partnerId ? { partnerId: query.partnerId } : {}),
      ...(query.q && query.q.trim().length > 0
        ? {
            OR: [
              { title: { contains: query.q.trim() } },
              { shortDescription: { contains: query.q.trim() } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        include: {
          partner: { select: { id: true, businessName: true, slug: true } },
          location: true,
          images: { orderBy: { sortOrder: 'asc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getListingDetail(listingId: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: {
        partner: {
          select: {
            id: true,
            businessName: true,
            slug: true,
            status: true,
            verificationStatus: true,
          },
        },
        location: true,
        cancellationPolicy: true,
        images: { orderBy: { sortOrder: 'asc' } },
        hotelProperty: {
          include: {
            amenities: true,
            roomTypes: { include: { amenities: true } },
          },
        },
        tourPackage: { include: { items: true, schedules: true } },
        vehicle: { include: { requirements: true, features: true } },
      },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    return listing;
  }

  async moderateListing(
    adminId: string,
    listingId: string,
    dto: ModerateListingDto,
  ) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: { partner: true },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    const allowedTransitions: Record<PublicationStatus, PublicationStatus[]> = {
      [PublicationStatus.DRAFT]: [PublicationStatus.ARCHIVED],
      [PublicationStatus.PENDING_REVIEW]: [
        PublicationStatus.PUBLISHED,
        PublicationStatus.REJECTED,
        PublicationStatus.ARCHIVED,
      ],
      [PublicationStatus.PUBLISHED]: [
        PublicationStatus.ARCHIVED,
        PublicationStatus.REJECTED,
      ],
      [PublicationStatus.REJECTED]: [PublicationStatus.ARCHIVED],
      [PublicationStatus.ARCHIVED]: [PublicationStatus.PENDING_REVIEW],
    };

    const allowed = allowedTransitions[listing.publicationStatus] ?? [];
    if (!allowed.includes(dto.status)) {
      throw new BadRequestException(
        `Invalid listing publication status transition from ${listing.publicationStatus} to ${dto.status}`,
      );
    }

    if (
      dto.status === PublicationStatus.REJECTED &&
      (!dto.moderationNotes || dto.moderationNotes.trim().length === 0)
    ) {
      throw new BadRequestException(
        'moderationNotes is required when rejecting a listing',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.listing.update({
        where: { id: listingId },
        data: {
          publicationStatus: dto.status,
          moderationNotes: dto.moderationNotes ?? null,
          moderatedBy: adminId,
          moderatedAt: new Date(),
          ...(dto.isFeatured !== undefined
            ? { isFeatured: dto.isFeatured }
            : {}),
        },
      });

      await this.notificationsService.create(
        {
          userId: listing.partner.userId,
          type:
            dto.status === PublicationStatus.PUBLISHED
              ? NotificationType.LISTING_APPROVED
              : NotificationType.LISTING_REJECTED,
          title: `Listing ${dto.status}`,
          message: `Your listing "${listing.title}" is now ${dto.status}.`,
          entityType: 'Listing',
          entityId: listingId,
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'LISTING_MODERATED',
          entityType: 'Listing',
          entityId: listingId,
          oldValues: { publicationStatus: listing.publicationStatus },
          newValues: { publicationStatus: dto.status },
        },
        tx,
      );

      return updated;
    });
  }

  async listBookings(query: AdminBookingsQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.BookingWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.partnerId ? { partnerId: query.partnerId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: {
          customer: { select: { id: true, fullName: true, email: true } },
          partner: { select: { id: true, businessName: true } },
          listing: { select: { id: true, title: true, category: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.booking.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getBookingDetail(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        customer: { select: { id: true, fullName: true, email: true, phone: true } },
        partner: { select: { id: true, businessName: true, operationalEmail: true } },
        listing: { select: { id: true, title: true, slug: true, category: true } },
        statusHistories: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    return booking;
  }

  async listPayments(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({
        include: {
          booking: { select: { bookingCode: true, customerId: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.payment.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listCommissions(query: AdminCommissionsQueryDto) {
    const where: Prisma.CommissionWhereInput = {
      ...(query.partnerId ? { partnerId: query.partnerId } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
      ...(query.status ? { status: query.status } : {}),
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
          partner: { select: { id: true, businessName: true } },
          booking: { select: { bookingCode: true, status: true } },
        },
        orderBy: { createdAt: query.sortBy === 'oldest' ? 'asc' : 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.commission.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listPartnerLedger(query: AdminLedgerQueryDto) {
    const where: Prisma.PartnerLedgerEntryWhereInput = {
      ...(query.partnerId ? { partnerId: query.partnerId } : {}),
      ...(query.bookingId ? { bookingId: query.bookingId } : {}),
      ...(query.entryType ? { entryType: query.entryType } : {}),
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
        include: {
          partner: { select: { id: true, businessName: true } },
        },
        orderBy: { createdAt: query.sortBy === 'oldest' ? 'asc' : 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.partnerLedgerEntry.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listPartnerPaymentConfirmations(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.partnerPaymentConfirmation.findMany({
        include: {
          partner: { select: { id: true, businessName: true } },
          booking: { select: { bookingCode: true, remainingAmount: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.partnerPaymentConfirmation.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listRefunds(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({
        include: {
          booking: { select: { bookingCode: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.refund.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async listSettlements(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.partnerLedgerEntry.findMany({
        where: { entryType: LedgerEntryType.SETTLEMENT },
        include: {
          partner: { select: { id: true, businessName: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.partnerLedgerEntry.count({
        where: { entryType: LedgerEntryType.SETTLEMENT },
      }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async settleCommission(
    adminId: string,
    commissionId: string,
    description: string,
  ) {
    const commission = await this.prisma.commission.findUnique({
      where: { id: commissionId },
    });
    if (!commission) {
      throw new NotFoundException('Commission not found');
    }
    if (commission.status !== CommissionStatus.DUE) {
      throw new ConflictException(
        `Commission cannot be settled from status ${commission.status}`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const settledAt = new Date();
      const claim = await tx.commission.updateMany({
        where: { id: commissionId, status: CommissionStatus.DUE },
        data: {
          status: CommissionStatus.SETTLED,
          settledAt,
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException(
          'Commission has already been settled or updated concurrently',
        );
      }

      const updated = await tx.commission.findUnique({
        where: { id: commissionId },
      });

      await tx.partnerLedgerEntry.createMany({
        skipDuplicates: true,
        data: [
          {
            partnerId: commission.partnerId,
            bookingId: commission.bookingId,
            entryType: LedgerEntryType.SETTLEMENT,
            referenceType: 'Commission',
            referenceId: commission.id,
            debitAmount: new Prisma.Decimal(0),
            creditAmount: commission.commissionAmount,
            currency: commission.currency,
            description: description.trim(),
          },
        ],
      });

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'COMMISSION_SETTLED',
          entityType: 'Commission',
          entityId: commission.id,
          oldValues: { status: CommissionStatus.DUE },
          newValues: {
            status: CommissionStatus.SETTLED,
            settledAt: settledAt.toISOString(),
            settledBy: adminId,
            description: description.trim(),
          },
        },
        tx,
      );

      return updated;
    });
  }

  async listAuditLogs(query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.auditLog.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.limit);
  }
}
