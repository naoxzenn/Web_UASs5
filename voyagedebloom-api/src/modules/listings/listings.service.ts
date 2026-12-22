import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DpType,
  ListingCategory,
  PartnerStatus,
  Prisma,
  PublicationStatus,
} from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { toSlug } from '../../common/utils/slug.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CreateListingDto,
  CreateRoomTypeDto,
  UpdateListingDto,
} from './dto/listing.dto.js';

const COMMISSION_RATE_PERCENT = 10;

@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  validateDpConfiguration(
    dpType: DpType,
    dpValue: number,
    basePrice: number,
  ): void {
    if (dpType === DpType.PERCENTAGE) {
      if (dpValue < COMMISSION_RATE_PERCENT || dpValue > 100) {
        throw new BadRequestException(
          `Percentage DP must be between ${COMMISSION_RATE_PERCENT}% and 100% so platform commission (10%) can be covered`,
        );
      }
    } else {
      const minFixedDp = basePrice * (COMMISSION_RATE_PERCENT / 100);
      if (dpValue < minFixedDp || dpValue > basePrice) {
        throw new BadRequestException(
          `Fixed DP must be at least 10% of basePrice (${minFixedDp}) and cannot exceed basePrice (${basePrice})`,
        );
      }
    }
  }

  private async getActivePartnerByUserId(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile is required');
    }
    if (partner.status !== PartnerStatus.ACTIVE) {
      throw new ForbiddenException('Partner account is not active');
    }
    return partner;
  }

  async createListing(userId: string, dto: CreateListingDto) {
    const partner = await this.getActivePartnerByUserId(userId);
    this.validateDpConfiguration(dto.dpType, dto.dpValue, dto.basePrice);
    this.validateCategoryPayload(dto);

    const slug = toSlug(dto.title, true);

    return this.prisma.$transaction(async (tx) => {
      const location = await tx.location.create({
        data: {
          country: dto.location.country ?? 'Indonesia',
          province: dto.location.province,
          city: dto.location.city,
          district: dto.location.district ?? null,
          address: dto.location.address,
          postalCode: dto.location.postalCode ?? null,
          latitude:
            dto.location.latitude !== undefined
              ? new Prisma.Decimal(dto.location.latitude)
              : null,
          longitude:
            dto.location.longitude !== undefined
              ? new Prisma.Decimal(dto.location.longitude)
              : null,
        },
      });

      const listing = await tx.listing.create({
        data: {
          partnerId: partner.id,
          locationId: location.id,
          cancellationPolicyId: dto.cancellationPolicyId ?? null,
          category: dto.category,
          title: dto.title.trim(),
          slug,
          shortDescription: dto.shortDescription?.trim() ?? null,
          description: dto.description.trim(),
          basePrice: new Prisma.Decimal(dto.basePrice),
          dpType: dto.dpType,
          dpValue: new Prisma.Decimal(dto.dpValue),
          confirmationType: dto.confirmationType,
          publicationStatus: PublicationStatus.DRAFT,
        },
      });

      if (dto.images && dto.images.length > 0) {
        await tx.listingImage.createMany({
          data: dto.images.map((img, idx) => ({
            listingId: listing.id,
            url: img.url,
            publicId: img.publicId ?? null,
            altText: img.altText ?? null,
            sortOrder: idx,
            isPrimary: img.isPrimary ?? idx === 0,
          })),
        });
      }

      if (dto.category === ListingCategory.STAY && dto.hotel) {
        await tx.hotelProperty.create({
          data: {
            listingId: listing.id,
            starRating: dto.hotel.starRating ?? null,
            checkInTime: dto.hotel.checkInTime ?? '14:00',
            checkOutTime: dto.hotel.checkOutTime ?? '12:00',
            amenities: dto.hotel.amenities ?? [],
          },
        });
      } else if (dto.category === ListingCategory.EXPLORE && dto.tour) {
        await tx.tourPackage.create({
          data: {
            listingId: listing.id,
            durationHours: dto.tour.durationHours ?? null,
            durationDays: dto.tour.durationDays ?? 1,
            meetingPoint: dto.tour.meetingPoint,
            itinerary: dto.tour.itinerary as Prisma.InputJsonValue,
            inclusions: dto.tour.inclusions ?? [],
            exclusions: dto.tour.exclusions ?? [],
            minParticipants: dto.tour.minParticipants ?? 1,
            maxParticipants: dto.tour.maxParticipants,
          },
        });
      } else if (dto.category === ListingCategory.MOVE && dto.vehicle) {
        await tx.vehicle.create({
          data: {
            listingId: listing.id,
            vehicleType: dto.vehicle.vehicleType,
            brand: dto.vehicle.brand,
            model: dto.vehicle.model,
            year: dto.vehicle.year ?? null,
            transmission: dto.vehicle.transmission,
            seatCapacity: dto.vehicle.seatCapacity,
            luggageCapacity: dto.vehicle.luggageCapacity ?? 2,
            withDriver: dto.vehicle.withDriver ?? false,
            requirements: dto.vehicle.requirements ?? [],
            dailyRate: new Prisma.Decimal(dto.vehicle.dailyRate),
          },
        });
      }

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'LISTING_CREATED',
          entityType: 'Listing',
          entityId: listing.id,
          newValues: { title: listing.title, category: listing.category },
        },
        tx,
      );

      return tx.listing.findUnique({
        where: { id: listing.id },
        include: {
          location: true,
          images: true,
          hotelProperty: { include: { roomTypes: true } },
          tourPackage: true,
          vehicle: true,
        },
      });
    });
  }

  async listPartnerListings(userId: string, query: PaginationQueryDto) {
    const partner = await this.getActivePartnerByUserId(userId);
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where: { partnerId: partner.id },
        include: {
          location: true,
          images: { orderBy: { sortOrder: 'asc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.listing.count({ where: { partnerId: partner.id } }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async updateListing(
    userId: string,
    listingId: string,
    dto: UpdateListingDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    const nextDpType = dto.dpType ?? listing.dpType;
    const nextDpValue = dto.dpValue ?? Number(listing.dpValue);
    const nextBasePrice = dto.basePrice ?? Number(listing.basePrice);
    this.validateDpConfiguration(nextDpType, nextDpValue, nextBasePrice);

    return this.prisma.listing.update({
      where: { id: listingId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.shortDescription !== undefined
          ? { shortDescription: dto.shortDescription.trim() }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() }
          : {}),
        ...(dto.basePrice !== undefined
          ? { basePrice: new Prisma.Decimal(dto.basePrice) }
          : {}),
        ...(dto.dpType !== undefined ? { dpType: dto.dpType } : {}),
        ...(dto.dpValue !== undefined
          ? { dpValue: new Prisma.Decimal(dto.dpValue) }
          : {}),
        ...(dto.confirmationType !== undefined
          ? { confirmationType: dto.confirmationType }
          : {}),
        ...(dto.cancellationPolicyId !== undefined
          ? { cancellationPolicyId: dto.cancellationPolicyId }
          : {}),
      },
    });
  }

  async submitForReview(userId: string, listingId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }
    if (
      listing.publicationStatus !== PublicationStatus.DRAFT &&
      listing.publicationStatus !== PublicationStatus.REJECTED
    ) {
      throw new BadRequestException(
        'Only DRAFT or REJECTED listings can be submitted for review',
      );
    }

    return this.prisma.listing.update({
      where: { id: listingId },
      data: { publicationStatus: PublicationStatus.PENDING_REVIEW },
    });
  }

  async addRoomType(
    userId: string,
    listingId: string,
    dto: CreateRoomTypeDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: { hotelProperty: true },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }
    if (
      listing.category !== ListingCategory.STAY ||
      !listing.hotelProperty
    ) {
      throw new BadRequestException('Room types are only valid for STAY listings');
    }

    return this.prisma.roomType.create({
      data: {
        hotelPropertyId: listing.hotelProperty.id,
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        maxGuests: dto.maxGuests,
        bedType: dto.bedType ?? null,
        sizeSqm: dto.sizeSqm ?? null,
        basePrice: new Prisma.Decimal(dto.basePrice),
        amenities: dto.amenities ?? [],
      },
    });
  }

  private validateCategoryPayload(dto: CreateListingDto): void {
    if (dto.category === ListingCategory.STAY && !dto.hotel) {
      throw new BadRequestException('hotel details are required for STAY listing');
    }
    if (dto.category === ListingCategory.EXPLORE && !dto.tour) {
      throw new BadRequestException('tour details are required for EXPLORE listing');
    }
    if (dto.category === ListingCategory.MOVE && !dto.vehicle) {
      throw new BadRequestException('vehicle details are required for MOVE listing');
    }
  }
}
