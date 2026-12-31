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
  UserStatus,
} from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PartnersService } from '../partners/partners.service.js';
import type {
  AdminBookingsQueryDto,
  AdminCancellationPoliciesQueryDto,
  AdminCommissionsQueryDto,
  AdminLedgerQueryDto,
  AdminListingsQueryDto,
  CreateCancellationPolicyDto,
  ModerateListingDto,
  ReactivatePartnerDto,
  ReviewPartnerApplicationDto,
  SuspendPartnerDto,
  UpdateCancellationPolicyDto,
  UpdateUserStatusDto,
} from './dto/admin.dto.js';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partnersService: PartnersService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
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
      include: {
        partner: {
          select: { id: true, status: true, verificationStatus: true },
        },
      },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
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

      // Keep Partner.status consistent when suspending a user who owns a Partner profile
      if (
        dto.status === UserStatus.SUSPENDED &&
        user.partner &&
        user.partner.status !== PartnerStatus.SUSPENDED
      ) {
        await tx.partner.update({
          where: { id: user.partner.id },
          data: {
            status: PartnerStatus.SUSPENDED,
            verificationStatus: PartnerVerificationStatus.SUSPENDED,
          },
        });
      }

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'ADMIN_USER_UPDATED',
          entityType: 'User',
          entityId: targetUserId,
          oldValues: {
            status: user.status,
            role: user.role,
            ...(user.partner ? { partnerStatus: user.partner.status } : {}),
          },
          newValues: {
            status: updated.status,
            role: updated.role,
            ...(dto.status === UserStatus.SUSPENDED && user.partner
              ? { partnerStatus: PartnerStatus.SUSPENDED }
              : {}),
          },
        },
        tx,
      );

      return updated;
    });
  }

  async suspendPartner(
    adminId: string,
    partnerId: string,
    dto: SuspendPartnerDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException(
        'Suspension reason must be at least 3 non-whitespace characters',
      );
    }

    const partner = await this.prisma.partner.findUnique({
      where: { id: partnerId },
      include: {
        user: { select: { id: true, email: true, fullName: true, status: true } },
      },
    });
    if (!partner) {
      throw new NotFoundException('Partner not found');
    }

    if (
      partner.status === PartnerStatus.SUSPENDED &&
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      return {
        idempotent: true,
        partner: {
          id: partner.id,
          userId: partner.userId,
          businessName: partner.businessName,
          status: partner.status,
          verificationStatus: partner.verificationStatus,
          updatedAt: partner.updatedAt,
        },
      };
    }

    const now = new Date();
    const updatedPartner = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.partner.updateMany({
        where: { id: partnerId, status: partner.status },
        data: {
          status: PartnerStatus.SUSPENDED,
          verificationStatus: PartnerVerificationStatus.SUSPENDED,
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException(
          'Partner status was modified concurrently; please retry',
        );
      }

      const fresh = await tx.partner.findUnique({
        where: { id: partnerId },
        select: {
          id: true,
          userId: true,
          businessName: true,
          status: true,
          verificationStatus: true,
          updatedAt: true,
        },
      });

      await this.notificationsService.create(
        {
          userId: partner.userId,
          type: NotificationType.SYSTEM,
          title: 'Partner Account Suspended',
          message: `Your partner profile "${partner.businessName}" has been suspended. Reason: ${reason}`,
          entityType: 'Partner',
          entityId: partner.id,
          eventKey: `partner-suspended:${partner.id}:${now.getTime()}`,
          data: { partnerId: partner.id, reason },
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'PARTNER_SUSPENDED',
          entityType: 'Partner',
          entityId: partner.id,
          oldValues: {
            status: partner.status,
            verificationStatus: partner.verificationStatus,
          },
          newValues: {
            status: PartnerStatus.SUSPENDED,
            verificationStatus: PartnerVerificationStatus.SUSPENDED,
            reason,
            userId: partner.userId,
          },
        },
        tx,
      );

      return fresh;
    });

    await this.mailService.sendEmail({
      to: partner.operationalEmail,
      subject: `Partner Account Suspended: ${partner.businessName}`,
      html: `<p>Hello ${partner.contactPerson ?? partner.user.fullName},</p><p>Your partner profile <strong>${partner.businessName}</strong> has been suspended.</p><p>Reason: ${reason}</p>`,
    });

    return {
      idempotent: false,
      partner: updatedPartner,
    };
  }

  async reactivatePartner(
    adminId: string,
    partnerId: string,
    dto: ReactivatePartnerDto,
  ) {
    const partner = await this.prisma.partner.findUnique({
      where: { id: partnerId },
      include: {
        user: { select: { id: true, email: true, fullName: true, status: true } },
      },
    });
    if (!partner) {
      throw new NotFoundException('Partner not found');
    }

    if (partner.user.status === UserStatus.SUSPENDED) {
      throw new BadRequestException(
        'Cannot reactivate partner while the underlying user account is SUSPENDED; reactivate user status first',
      );
    }

    if (
      partner.status === PartnerStatus.ACTIVE &&
      partner.verificationStatus === PartnerVerificationStatus.VERIFIED
    ) {
      return {
        idempotent: true,
        partner: {
          id: partner.id,
          userId: partner.userId,
          businessName: partner.businessName,
          status: partner.status,
          verificationStatus: partner.verificationStatus,
          updatedAt: partner.updatedAt,
        },
      };
    }

    const now = new Date();
    const notes = dto.notes?.trim() || null;

    const updatedPartner = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.partner.updateMany({
        where: { id: partnerId, status: partner.status },
        data: {
          status: PartnerStatus.ACTIVE,
          verificationStatus: PartnerVerificationStatus.VERIFIED,
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException(
          'Partner status was modified concurrently; please retry',
        );
      }

      const fresh = await tx.partner.findUnique({
        where: { id: partnerId },
        select: {
          id: true,
          userId: true,
          businessName: true,
          status: true,
          verificationStatus: true,
          updatedAt: true,
        },
      });

      await this.notificationsService.create(
        {
          userId: partner.userId,
          type: NotificationType.SYSTEM,
          title: 'Partner Account Reactivated',
          message: `Your partner profile "${partner.businessName}" has been reactivated and can now resume operations.`,
          entityType: 'Partner',
          entityId: partner.id,
          eventKey: `partner-reactivated:${partner.id}:${now.getTime()}`,
          data: { partnerId: partner.id, ...(notes ? { notes } : {}) },
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'PARTNER_REACTIVATED',
          entityType: 'Partner',
          entityId: partner.id,
          oldValues: {
            status: partner.status,
            verificationStatus: partner.verificationStatus,
          },
          newValues: {
            status: PartnerStatus.ACTIVE,
            verificationStatus: PartnerVerificationStatus.VERIFIED,
            ...(notes ? { notes } : {}),
            userId: partner.userId,
          },
        },
        tx,
      );

      return fresh;
    });

    await this.mailService.sendEmail({
      to: partner.operationalEmail,
      subject: `Partner Account Reactivated: ${partner.businessName}`,
      html: `<p>Hello ${partner.contactPerson ?? partner.user.fullName},</p><p>Your partner profile <strong>${partner.businessName}</strong> has been reactivated.</p>${notes ? `<p>Notes: ${notes}</p>` : ''}`,
    });

    return {
      idempotent: false,
      partner: updatedPartner,
    };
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
            eventKey: `partner-app-rejected:${applicationId}`,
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

      await this.mailService.sendPartnerApplicationStatusNotification(
        application.operationalEmail,
        application.contactPerson,
        application.businessName,
        false,
        reason,
      );

      return rejected;
    }

    const slug = await this.partnersService.generateUniqueSlug(
      application.businessName,
    );

    const partnerResult = await this.prisma.$transaction(async (tx) => {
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
          eventKey: `partner-app-approved:${applicationId}`,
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

    await this.mailService.sendPartnerApplicationStatusNotification(
      application.operationalEmail,
      application.contactPerson,
      application.businessName,
      true,
    );

    return partnerResult;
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
          eventKey: `listing-moderated:${listingId}:${dto.status}:${Date.now()}`,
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

  // ==========================================
  // CANCELLATION POLICY MANAGEMENT
  // ==========================================

  async createCancellationPolicy(
    adminId: string,
    dto: CreateCancellationPolicyDto,
  ) {
    const name = dto.name.trim();
    const description = dto.description.trim();
    const isActive = dto.isActive ?? true;
    const isDefault = dto.isDefault ?? false;

    if (isDefault && !isActive) {
      throw new BadRequestException(
        'An inactive cancellation policy cannot be set as default',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (isDefault) {
          await tx.cancellationPolicy.updateMany({
            where: { isDefault: true },
            data: { isDefault: false },
          });
        }

        const created = await tx.cancellationPolicy.create({
          data: {
            name,
            description,
            freeCancelHoursBefore: dto.freeCancelHoursBefore,
            refundPercentage: new Prisma.Decimal(
              dto.refundPercentage,
            ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
            isDefault,
            isActive,
          },
        });

        await this.auditService.log(
          {
            actorId: adminId,
            actorRole: 'ADMIN',
            action: 'CANCELLATION_POLICY_CREATED',
            entityType: 'CancellationPolicy',
            entityId: created.id,
            newValues: {
              name: created.name,
              freeCancelHoursBefore: created.freeCancelHoursBefore,
              refundPercentage: created.refundPercentage.toString(),
              isDefault: created.isDefault,
              isActive: created.isActive,
            },
          },
          tx,
        );

        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Cancellation policy with name "${name}" already exists`,
        );
      }
      throw error;
    }
  }

  async listCancellationPolicies(query: AdminCancellationPoliciesQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.CancellationPolicyWhereInput = {
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.q?.trim()
        ? { name: { contains: query.q.trim() } }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.cancellationPolicy.findMany({
        where,
        include: {
          _count: { select: { listings: true } },
        },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.cancellationPolicy.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getCancellationPolicyDetail(policyId: string) {
    const policy = await this.prisma.cancellationPolicy.findUnique({
      where: { id: policyId },
      include: {
        _count: { select: { listings: true } },
      },
    });
    if (!policy) {
      throw new NotFoundException('Cancellation policy not found');
    }
    return policy;
  }

  async updateCancellationPolicy(
    adminId: string,
    policyId: string,
    dto: UpdateCancellationPolicyDto,
  ) {
    if (
      dto.name === undefined &&
      dto.description === undefined &&
      dto.freeCancelHoursBefore === undefined &&
      dto.refundPercentage === undefined &&
      dto.isDefault === undefined
    ) {
      throw new BadRequestException('At least one field must be provided');
    }

    const existing = await this.prisma.cancellationPolicy.findUnique({
      where: { id: policyId },
    });
    if (!existing) {
      throw new NotFoundException('Cancellation policy not found');
    }
    if (dto.isDefault === true && !existing.isActive) {
      throw new BadRequestException(
        'Cannot set an inactive cancellation policy as default; activate it first',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault === true) {
          await tx.cancellationPolicy.updateMany({
            where: { isDefault: true, id: { not: policyId } },
            data: { isDefault: false },
          });
        }

        const updated = await tx.cancellationPolicy.update({
          where: { id: policyId },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.description !== undefined
              ? { description: dto.description.trim() }
              : {}),
            ...(dto.freeCancelHoursBefore !== undefined
              ? { freeCancelHoursBefore: dto.freeCancelHoursBefore }
              : {}),
            ...(dto.refundPercentage !== undefined
              ? {
                  refundPercentage: new Prisma.Decimal(
                    dto.refundPercentage,
                  ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
                }
              : {}),
            ...(dto.isDefault !== undefined
              ? { isDefault: dto.isDefault }
              : {}),
          },
        });

        await this.auditService.log(
          {
            actorId: adminId,
            actorRole: 'ADMIN',
            action: 'CANCELLATION_POLICY_UPDATED',
            entityType: 'CancellationPolicy',
            entityId: policyId,
            oldValues: {
              name: existing.name,
              freeCancelHoursBefore: existing.freeCancelHoursBefore,
              refundPercentage: existing.refundPercentage.toString(),
              isDefault: existing.isDefault,
            },
            newValues: {
              name: updated.name,
              freeCancelHoursBefore: updated.freeCancelHoursBefore,
              refundPercentage: updated.refundPercentage.toString(),
              isDefault: updated.isDefault,
            },
          },
          tx,
        );

        return updated;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Cancellation policy with name "${dto.name?.trim()}" already exists`,
        );
      }
      throw error;
    }
  }

  async updateCancellationPolicyStatus(
    adminId: string,
    policyId: string,
    isActive: boolean,
  ) {
    const existing = await this.prisma.cancellationPolicy.findUnique({
      where: { id: policyId },
    });
    if (!existing) {
      throw new NotFoundException('Cancellation policy not found');
    }

    if (existing.isActive === isActive) {
      return { idempotent: true, policy: existing };
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.cancellationPolicy.updateMany({
        where: { id: policyId, isActive: existing.isActive },
        data: {
          isActive,
          ...(!isActive && existing.isDefault ? { isDefault: false } : {}),
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException(
          'Cancellation policy status changed concurrently; please retry',
        );
      }

      const fresh = await tx.cancellationPolicy.findUnique({
        where: { id: policyId },
      });

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: isActive
            ? 'CANCELLATION_POLICY_ACTIVATED'
            : 'CANCELLATION_POLICY_DEACTIVATED',
          entityType: 'CancellationPolicy',
          entityId: policyId,
          oldValues: { isActive: existing.isActive, isDefault: existing.isDefault },
          newValues: { isActive, isDefault: fresh?.isDefault ?? false },
        },
        tx,
      );

      return fresh;
    });

    return { idempotent: false, policy: updated };
  }
}
