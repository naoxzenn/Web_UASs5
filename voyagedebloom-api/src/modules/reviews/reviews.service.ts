import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BookingStatus, Prisma, ReviewStatus } from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateReviewDto } from './dto/review.dto.js';

@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async createReview(customerId: string, dto: CreateReviewDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: dto.bookingId },
      include: { review: true },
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
    if (booking.review) {
      throw new ConflictException('A review already exists for this booking');
    }

    return this.prisma.$transaction(async (tx) => {
      const review = await tx.review.create({
        data: {
          bookingId: booking.id,
          listingId: booking.listingId,
          customerId,
          rating: dto.rating,
          title: dto.title?.trim() ?? null,
          comment: dto.comment.trim(),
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
          newValues: { rating: review.rating, listingId: review.listingId },
        },
        tx,
      );

      return review;
    });
  }

  async listListingReviews(listingId: string, query: PaginationQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where = { listingId, status: ReviewStatus.PUBLISHED };

    const [items, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        include: {
          customer: { select: { id: true, fullName: true, avatarUrl: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.review.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async moderateReview(
    adminId: string,
    reviewId: string,
    status: ReviewStatus,
  ) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.review.update({
        where: { id: reviewId },
        data: {
          status,
          moderatedBy: adminId,
          moderatedAt: new Date(),
        },
      });

      await this.recalculateListingRating(tx, review.listingId);

      await this.auditService.log(
        {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: 'REVIEW_MODERATED',
          entityType: 'Review',
          entityId: reviewId,
          oldValues: { status: review.status },
          newValues: { status },
        },
        tx,
      );

      return updated;
    });
  }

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
