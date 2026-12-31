import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  NotificationType,
  PartnerStatus,
  PartnerVerificationStatus,
  PaymentStatus,
  Prisma,
  PublicationStatus,
  ReviewStatus,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  AdminReviewQueryDto,
  CreateReviewDto,
  CustomerReviewQueryDto,
  ModerateReviewDto,
  PartnerReplyDto,
  PartnerReviewQueryDto,
  PublicReviewQueryDto,
  PublicReviewSort,
  UpdateReviewDto,
} from './dto/review.dto.js';

const ALLOWED_REVIEW_PAYMENT_STATUSES: PaymentStatus[] = [
  PaymentStatus.PARTIALLY_PAID,
  PaymentStatus.FULLY_PAID,
  PaymentStatus.PARTIALLY_REFUNDED,
];

@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly mailService: MailService,
  ) {}

  private buildOrderBy(
    sortBy: PublicReviewSort = 'newest',
  ): Prisma.ReviewOrderByWithRelationInput[] {
    if (sortBy === 'rating_desc') {
      return [{ rating: 'desc' }, { createdAt: 'desc' }];
    }
    if (sortBy === 'rating_asc') {
      return [{ rating: 'asc' }, { createdAt: 'desc' }];
    }
    return [{ createdAt: 'desc' }];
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
        'Suspended or inactive partner cannot reply to reviews',
      );
    }
    return partner;
  }

  private async getPartnerByUserIdReadOnly(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }
    return partner;
  }

  // ==========================================
  // CUSTOMER ENDPOINTS
  // ==========================================

  async createReview(customerId: string, dto: CreateReviewDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: dto.bookingId },
      include: {
        review: true,
        listing: {
          select: {
            id: true,
            title: true,
            partner: { select: { userId: true } },
          },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.customerId !== customerId) {
      throw new ForbiddenException('You can only review your own booking');
    }
    if (booking.status !== BookingStatus.COMPLETED) {
      throw new BadRequestException(
        'Reviews are only allowed after the booking is COMPLETED',
      );
    }
    if (
      !ALLOWED_REVIEW_PAYMENT_STATUSES.includes(booking.paymentStatus) ||
      booking.paidAmount.lte(0)
    ) {
      throw new BadRequestException(
        'Booking must have completed payment before submitting a review',
      );
    }
    if (dto.listingId && dto.listingId !== booking.listingId) {
      throw new BadRequestException(
        'Listing ID does not match the listing on this booking',
      );
    }
    if (booking.review) {
      throw new ConflictException('A review already exists for this booking');
    }

    const comment = dto.comment.trim();
    if (comment.length < 5) {
      throw new BadRequestException(
        'Review comment must be at least 5 non-whitespace characters',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const review = await tx.review.create({
          data: {
            bookingId: booking.id,
            listingId: booking.listingId,
            customerId,
            rating: dto.rating,
            title: dto.title?.trim() || null,
            comment,
            status: ReviewStatus.PUBLISHED,
          },
        });

        await this.recalculateListingRating(tx, booking.listingId);

        await this.auditService.log(
          {
            actorId: customerId,
            actorRole: 'CUSTOMER',
            action: 'REVIEW_CREATED',
            entityType: 'Review',
            entityId: review.id,
            newValues: {
              bookingId: booking.id,
              listingId: review.listingId,
              rating: review.rating,
            },
          },
          tx,
        );

        await this.notificationsService.create(
          {
            userId: booking.listing.partner.userId,
            type: NotificationType.REVIEW_RECEIVED,
            title: 'New Customer Review Received',
            message: `You received a ${review.rating}-star review for "${booking.listing.title}".`,
            entityType: 'Review',
            entityId: review.id,
            eventKey: `review-received:${review.id}`,
            data: { listingId: review.listingId, rating: review.rating },
          },
          tx,
        );

        return review;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A review already exists for this booking');
      }
      throw error;
    }
  }

  async listCustomerReviews(customerId: string, query: CustomerReviewQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.ReviewWhereInput = {
      customerId,
      ...(query.status ? { status: query.status } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        include: {
          listing: {
            select: {
              id: true,
              title: true,
              slug: true,
              category: true,
              thumbnailUrl: true,
            },
          },
          booking: {
            select: {
              id: true,
              bookingCode: true,
              startDate: true,
              endDate: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.review.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getCustomerReviewDetail(customerId: string, reviewId: string) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        listing: {
          select: {
            id: true,
            title: true,
            slug: true,
            category: true,
            thumbnailUrl: true,
          },
        },
        booking: {
          select: {
            id: true,
            bookingCode: true,
            status: true,
            startDate: true,
            endDate: true,
          },
        },
      },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    if (review.customerId !== customerId) {
      throw new ForbiddenException('You do not own this review');
    }
    return review;
  }

  async updateCustomerReview(
    customerId: string,
    reviewId: string,
    dto: UpdateReviewDto,
  ) {
    if (
      dto.rating === undefined &&
      dto.title === undefined &&
      dto.comment === undefined
    ) {
      throw new BadRequestException('At least one field must be provided');
    }

    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    if (review.customerId !== customerId) {
      throw new ForbiddenException('You do not own this review');
    }
    if (review.status === ReviewStatus.HIDDEN) {
      throw new ForbiddenException(
        'Hidden reviews moderated by admin cannot be edited',
      );
    }

    const nextComment =
      dto.comment !== undefined ? dto.comment.trim() : undefined;
    if (nextComment !== undefined && nextComment.length < 5) {
      throw new BadRequestException(
        'Review comment must be at least 5 non-whitespace characters',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.review.update({
        where: { id: reviewId },
        data: {
          ...(dto.rating !== undefined ? { rating: dto.rating } : {}),
          ...(dto.title !== undefined
            ? { title: dto.title.trim() || null }
            : {}),
          ...(nextComment !== undefined ? { comment: nextComment } : {}),
        },
      });

      if (dto.rating !== undefined && dto.rating !== review.rating) {
        await this.recalculateListingRating(tx, review.listingId);
      }

      await this.auditService.log(
        {
          actorId: customerId,
          actorRole: 'CUSTOMER',
          action: 'REVIEW_UPDATED',
          entityType: 'Review',
          entityId: review.id,
          oldValues: {
            rating: review.rating,
            title: review.title,
            comment: review.comment,
          },
          newValues: {
            rating: updated.rating,
            title: updated.title,
            comment: updated.comment,
          },
        },
        tx,
      );

      return updated;
    });
  }

  async deleteCustomerReview(customerId: string, reviewId: string) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    if (review.customerId !== customerId) {
      throw new ForbiddenException('You do not own this review');
    }

    await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.review.deleteMany({
        where: { id: reviewId, customerId },
      });
      if (deleted.count !== 1) {
        throw new NotFoundException('Review not found');
      }

      await this.recalculateListingRating(tx, review.listingId);

      await this.auditService.log(
        {
          actorId: customerId,
          actorRole: 'CUSTOMER',
          action: 'REVIEW_DELETED',
          entityType: 'Review',
          entityId: review.id,
          oldValues: {
            bookingId: review.bookingId,
            listingId: review.listingId,
            rating: review.rating,
            status: review.status,
          },
        },
        tx,
      );
    });

    return { deleted: true, id: reviewId };
  }

  // ==========================================
  // PARTNER ENDPOINTS
  // ==========================================

  async listPartnerReviews(userId: string, query: PartnerReviewQueryDto) {
    const partner = await this.getPartnerByUserIdReadOnly(userId);
    const skip = (query.page - 1) * query.limit;

    const where: Prisma.ReviewWhereInput = {
      listing: { partnerId: partner.id },
      status: { not: ReviewStatus.HIDDEN },
      ...(query.listingId ? { listingId: query.listingId } : {}),
      ...(query.rating !== undefined ? { rating: query.rating } : {}),
      ...(query.hasReply !== undefined
        ? query.hasReply
          ? { partnerReply: { not: null } }
          : { partnerReply: null }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        include: {
          customer: { select: { id: true, fullName: true, avatarUrl: true } },
          listing: { select: { id: true, title: true, slug: true, category: true } },
          booking: { select: { id: true, bookingCode: true } },
        },
        orderBy: this.buildOrderBy(query.sortBy),
        skip,
        take: query.limit,
      }),
      this.prisma.review.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getPartnerReviewDetail(userId: string, reviewId: string) {
    const partner = await this.getPartnerByUserIdReadOnly(userId);
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        customer: { select: { id: true, fullName: true, avatarUrl: true } },
        listing: {
          select: {
            id: true,
            partnerId: true,
            title: true,
            slug: true,
            category: true,
          },
        },
        booking: {
          select: { id: true, bookingCode: true, startDate: true, endDate: true },
        },
      },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    if (review.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing review');
    }
    if (review.status === ReviewStatus.HIDDEN) {
      throw new NotFoundException('Review not found');
    }
    return review;
  }

  async createPartnerReply(
    userId: string,
    reviewId: string,
    dto: PartnerReplyDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const replyText = dto.reply.trim();
    if (replyText.length < 2) {
      throw new BadRequestException(
        'Reply must be at least 2 non-whitespace characters',
      );
    }

    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        listing: { select: { id: true, partnerId: true, title: true } },
        customer: { select: { id: true, email: true, fullName: true } },
      },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    if (review.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing review');
    }
    if (review.status !== ReviewStatus.PUBLISHED) {
      throw new BadRequestException(
        'Cannot reply to a review that is not PUBLISHED',
      );
    }
    if (review.partnerReply !== null) {
      throw new ConflictException(
        'A partner reply already exists for this review; use PATCH to update',
      );
    }

    const now = new Date();
    const claim = await this.prisma.review.updateMany({
      where: {
        id: reviewId,
        partnerReply: null,
        status: ReviewStatus.PUBLISHED,
      },
      data: {
        partnerReply: replyText,
        partnerRepliedBy: userId,
        partnerRepliedAt: now,
        partnerReplyUpdatedAt: now,
      },
    });
    if (claim.count !== 1) {
      throw new ConflictException('Partner reply was already submitted');
    }

    const updated = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'PARTNER',
      action: 'REVIEW_REPLY_CREATED',
      entityType: 'Review',
      entityId: reviewId,
      newValues: { partnerId: partner.id, partnerReply: replyText },
    });

    await this.notificationsService.create({
      userId: review.customerId,
      type: NotificationType.REVIEW_REPLIED,
      title: 'Partner Replied to Your Review',
      message: `The partner for "${review.listing.title}" replied to your review.`,
      entityType: 'Review',
      entityId: reviewId,
      eventKey: `review-replied:${reviewId}`,
      data: { listingId: review.listingId },
    });

    await this.mailService.sendReviewReplyNotification(
      review.customer.email,
      review.customer.fullName,
      review.listing.title,
      replyText,
    );

    return updated;
  }

  async updatePartnerReply(
    userId: string,
    reviewId: string,
    dto: PartnerReplyDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const replyText = dto.reply.trim();
    if (replyText.length < 2) {
      throw new BadRequestException(
        'Reply must be at least 2 non-whitespace characters',
      );
    }

    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        listing: { select: { id: true, partnerId: true, title: true } },
        customer: { select: { id: true, email: true, fullName: true } },
      },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    if (review.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing review');
    }
    if (review.status !== ReviewStatus.PUBLISHED) {
      throw new BadRequestException(
        'Cannot update reply on a review that is not PUBLISHED',
      );
    }
    if (review.partnerReply === null) {
      throw new BadRequestException(
        'No existing reply found; use POST to create a reply first',
      );
    }

    const updated = await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        partnerReply: replyText,
        partnerRepliedBy: userId,
        partnerReplyUpdatedAt: new Date(),
      },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'PARTNER',
      action: 'REVIEW_REPLY_UPDATED',
      entityType: 'Review',
      entityId: reviewId,
      oldValues: { partnerReply: review.partnerReply },
      newValues: { partnerReply: replyText },
    });

    return updated;
  }

  // ==========================================
  // ADMIN MODERATION ENDPOINTS
  // ==========================================

  async listAdminReviews(query: AdminReviewQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.ReviewWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.rating !== undefined ? { rating: query.rating } : {}),
      ...(query.listingId ? { listingId: query.listingId } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.partnerId ? { listing: { partnerId: query.partnerId } } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        include: {
          customer: { select: { id: true, fullName: true, email: true } },
          listing: {
            select: {
              id: true,
              title: true,
              slug: true,
              category: true,
              partner: { select: { id: true, businessName: true } },
            },
          },
          booking: { select: { id: true, bookingCode: true } },
        },
        orderBy: this.buildOrderBy(query.sortBy),
        skip,
        take: query.limit,
      }),
      this.prisma.review.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getAdminReviewDetail(reviewId: string) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        customer: { select: { id: true, fullName: true, email: true } },
        listing: {
          select: {
            id: true,
            title: true,
            slug: true,
            category: true,
            partner: { select: { id: true, businessName: true } },
          },
        },
        booking: {
          select: {
            id: true,
            bookingCode: true,
            status: true,
            paymentStatus: true,
          },
        },
      },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    return review;
  }

  async moderateReview(
    adminId: string,
    reviewId: string,
    dto: ModerateReviewDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException(
        'Moderation reason must be at least 3 non-whitespace characters',
      );
    }

    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.review.updateMany({
        where: { id: reviewId, status: review.status },
        data: {
          status: dto.status,
          moderationReason: reason,
          moderatedBy: adminId,
          moderatedAt: new Date(),
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException('Review was moderated concurrently');
      }

      const updated = await tx.review.findUnique({ where: { id: reviewId } });
      await this.recalculateListingRating(tx, review.listingId);

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'REVIEW_MODERATED',
          entityType: 'Review',
          entityId: reviewId,
          oldValues: {
            status: review.status,
            moderationReason: review.moderationReason,
          },
          newValues: {
            status: dto.status,
            moderationReason: reason,
          },
        },
        tx,
      );

      return updated;
    });
  }

  // ==========================================
  // PUBLIC DISCOVERY ENDPOINTS
  // ==========================================

  private async assertPublishedListingExists(listingId: string): Promise<void> {
    const listing = await this.prisma.listing.findFirst({
      where: {
        id: listingId,
        publicationStatus: PublicationStatus.PUBLISHED,
        partner: { status: PartnerStatus.ACTIVE },
      },
      select: { id: true },
    });
    if (!listing) {
      throw new NotFoundException('Published listing not found');
    }
  }

  async listListingReviews(listingId: string, query: PublicReviewQueryDto) {
    await this.assertPublishedListingExists(listingId);

    const skip = (query.page - 1) * query.limit;
    const where: Prisma.ReviewWhereInput = {
      listingId,
      status: ReviewStatus.PUBLISHED,
      ...(query.rating !== undefined ? { rating: query.rating } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        select: {
          id: true,
          rating: true,
          title: true,
          comment: true,
          partnerReply: true,
          partnerRepliedAt: true,
          partnerReplyUpdatedAt: true,
          createdAt: true,
          updatedAt: true,
          customer: {
            select: { id: true, fullName: true, avatarUrl: true },
          },
        },
        orderBy: this.buildOrderBy(query.sortBy),
        skip,
        take: query.limit,
      }),
      this.prisma.review.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getListingRatingSummary(listingId: string) {
    await this.assertPublishedListingExists(listingId);

    const [agg, grouped] = await Promise.all([
      this.prisma.review.aggregate({
        where: { listingId, status: ReviewStatus.PUBLISHED },
        _avg: { rating: true },
        _count: { id: true },
      }),
      this.prisma.review.groupBy({
        by: ['rating'],
        where: { listingId, status: ReviewStatus.PUBLISHED },
        _count: { id: true },
      }),
    ]);

    const distribution: Record<1 | 2 | 3 | 4 | 5, number> = {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
    };

    for (const row of grouped) {
      if (row.rating >= 1 && row.rating <= 5) {
        distribution[row.rating as 1 | 2 | 3 | 4 | 5] = row._count.id;
      }
    }

    const averageRating = Number(
      new Prisma.Decimal(agg._avg.rating ?? 0).toDecimalPlaces(2).toString(),
    );

    return {
      listingId,
      averageRating,
      totalReviews: agg._count.id,
      distribution,
    };
  }

  // ==========================================
  // RATING AGGREGATION
  // ==========================================

  private async recalculateListingRating(
    tx: Prisma.TransactionClient,
    listingId: string,
  ): Promise<void> {
    const agg = await tx.review.aggregate({
      where: { listingId, status: ReviewStatus.PUBLISHED },
      _avg: { rating: true },
      _count: { id: true },
    });

    await tx.listing.update({
      where: { id: listingId },
      data: {
        averageRating: new Prisma.Decimal(agg._avg.rating ?? 0).toDecimalPlaces(
          2,
        ),
        reviewCount: agg._count.id,
      },
    });
  }
}
