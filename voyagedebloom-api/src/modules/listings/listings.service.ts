import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DpType,
  ListingCategory,
  NotificationType,
  PartnerStatus,
  PartnerVerificationStatus,
  Prisma,
  PublicationStatus,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { toSlug } from '../../common/utils/slug.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MediaService } from '../media/media.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  AddListingImageDto,
  CreateListingDto,
  CreateRoomTypeDto,
  PartnerListingsQueryDto,
  UpdateListingDto,
  UpdateListingImageDto,
  UpdateRoomTypeDto,
} from './dto/listing.dto.js';

const COMMISSION_RATE_PERCENT = 10;

const LISTING_DETAIL_INCLUDE = {
  location: true,
  images: { orderBy: { sortOrder: 'asc' as const } },
  cancellationPolicy: true,
  hotelProperty: {
    include: {
      amenities: true,
      roomTypes: { include: { amenities: true } },
    },
  },
  tourPackage: {
    include: {
      items: true,
      schedules: true,
    },
  },
  vehicle: {
    include: {
      requirements: true,
      features: true,
    },
  },
};

@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly mediaService: MediaService,
    private readonly notificationsService: NotificationsService,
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
    if (
      partner.status !== PartnerStatus.ACTIVE ||
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      throw new ForbiddenException(
        'Partner account is not active or is suspended',
      );
    }
    return partner;
  }

  private async assertActiveCancellationPolicy(
    tx: Prisma.TransactionClient,
    cancellationPolicyId: string,
  ): Promise<void> {
    const policy = await tx.cancellationPolicy.findUnique({
      where: { id: cancellationPolicyId },
      select: { id: true, isActive: true },
    });
    if (!policy) {
      throw new NotFoundException('Cancellation policy not found');
    }
    if (!policy.isActive) {
      throw new BadRequestException(
        'Selected cancellation policy is inactive and cannot be assigned to a listing',
      );
    }
  }

  async createListing(userId: string, dto: CreateListingDto) {
    const partner = await this.getActivePartnerByUserId(userId);
    this.validateDpConfiguration(dto.dpType, dto.dpValue, dto.basePrice);
    this.validateCategoryPayload(dto);

    const slug = toSlug(dto.title, true);

    return this.prisma.$transaction(async (tx) => {
      if (dto.cancellationPolicyId) {
        await this.assertActiveCancellationPolicy(tx, dto.cancellationPolicyId);
      }
      const location = await tx.location.create({
        data: {
          country: dto.location.country ?? 'Indonesia',
          province: dto.location.province.trim(),
          city: dto.location.city.trim(),
          district: dto.location.district?.trim() ?? null,
          address: dto.location.address.trim(),
          postalCode: dto.location.postalCode?.trim() ?? null,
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
        const amenities = this.uniqueTrimmed(dto.hotel.amenities).map((name) => ({
          name,
        }));
        await tx.hotelProperty.create({
          data: {
            listingId: listing.id,
            accommodationType: dto.hotel.accommodationType?.trim() || 'HOTEL',
            starRating: dto.hotel.starRating ?? null,
            checkInTime: dto.hotel.checkInTime ?? '14:00',
            checkOutTime: dto.hotel.checkOutTime ?? '12:00',
            ...(amenities.length > 0
              ? { amenities: { create: amenities } }
              : {}),
          },
        });
      } else if (dto.category === ListingCategory.EXPLORE && dto.tour) {
        const items = [
          ...this.uniqueTrimmed(dto.tour.inclusions).map((description) => ({
            type: 'INCLUSION' as const,
            description,
          })),
          ...this.uniqueTrimmed(dto.tour.exclusions).map((description) => ({
            type: 'EXCLUSION' as const,
            description,
          })),
        ];
        await tx.tourPackage.create({
          data: {
            listingId: listing.id,
            tourType: dto.tour.tourType?.trim() ?? null,
            durationHours: dto.tour.durationHours ?? null,
            durationDays: dto.tour.durationDays ?? 1,
            meetingPoint: dto.tour.meetingPoint.trim(),
            itinerary: dto.tour.itinerary as Prisma.InputJsonValue,
            minParticipants: dto.tour.minParticipants ?? 1,
            maxParticipants: dto.tour.maxParticipants,
            ...(items.length > 0 ? { items: { create: items } } : {}),
          },
        });
      } else if (dto.category === ListingCategory.MOVE && dto.vehicle) {
        const requirements = this.uniqueTrimmed(dto.vehicle.requirements).map(
          (requirement) => ({ requirement }),
        );
        const features = this.uniqueTrimmed(dto.vehicle.features).map((name) => ({
          name,
        }));
        await tx.vehicle.create({
          data: {
            listingId: listing.id,
            vehicleType: dto.vehicle.vehicleType,
            brand: dto.vehicle.brand.trim(),
            model: dto.vehicle.model.trim(),
            year: dto.vehicle.year ?? null,
            transmission: dto.vehicle.transmission,
            seatCapacity: dto.vehicle.seatCapacity,
            luggageCapacity: dto.vehicle.luggageCapacity ?? 2,
            withDriver: dto.vehicle.withDriver ?? false,
            dailyRate: new Prisma.Decimal(dto.vehicle.dailyRate),
            ...(requirements.length > 0
              ? { requirements: { create: requirements } }
              : {}),
            ...(features.length > 0
              ? { features: { create: features } }
              : {}),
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
        include: LISTING_DETAIL_INCLUDE,
      });
    });
  }

  async listPartnerListings(userId: string, query: PartnerListingsQueryDto) {
    const partner = await this.getActivePartnerByUserId(userId);
    const skip = (query.page - 1) * query.limit;

    const where: Prisma.ListingWhereInput = {
      partnerId: partner.id,
      ...(query.category ? { category: query.category } : {}),
      ...(query.publicationStatus
        ? { publicationStatus: query.publicationStatus }
        : {}),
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

  async getPartnerListingDetail(userId: string, listingId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: LISTING_DETAIL_INCLUDE,
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }
    return listing;
  }

  async updateListing(
    userId: string,
    listingId: string,
    dto: UpdateListingDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: { hotelProperty: true, tourPackage: true, vehicle: true },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }
    if (listing.publicationStatus === PublicationStatus.ARCHIVED) {
      throw new BadRequestException('Archived listings cannot be edited');
    }

    const nextDpType = dto.dpType ?? listing.dpType;
    const nextDpValue = dto.dpValue ?? Number(listing.dpValue);
    const nextBasePrice = dto.basePrice ?? Number(listing.basePrice);
    this.validateDpConfiguration(nextDpType, nextDpValue, nextBasePrice);

    return this.prisma.$transaction(async (tx) => {
      if (
        dto.cancellationPolicyId !== undefined &&
        dto.cancellationPolicyId !== null &&
        dto.cancellationPolicyId !== listing.cancellationPolicyId
      ) {
        await this.assertActiveCancellationPolicy(tx, dto.cancellationPolicyId);
      }

      if (dto.location) {
        await tx.location.update({
          where: { id: listing.locationId },
          data: {
            ...(dto.location.country !== undefined
              ? { country: dto.location.country.trim() }
              : {}),
            ...(dto.location.province !== undefined
              ? { province: dto.location.province.trim() }
              : {}),
            ...(dto.location.city !== undefined
              ? { city: dto.location.city.trim() }
              : {}),
            ...(dto.location.district !== undefined
              ? { district: dto.location.district.trim() }
              : {}),
            ...(dto.location.address !== undefined
              ? { address: dto.location.address.trim() }
              : {}),
            ...(dto.location.postalCode !== undefined
              ? { postalCode: dto.location.postalCode.trim() }
              : {}),
            ...(dto.location.latitude !== undefined
              ? { latitude: new Prisma.Decimal(dto.location.latitude) }
              : {}),
            ...(dto.location.longitude !== undefined
              ? { longitude: new Prisma.Decimal(dto.location.longitude) }
              : {}),
          },
        });
      }

      if (dto.images) {
        await tx.listingImage.deleteMany({ where: { listingId } });
        if (dto.images.length > 0) {
          await tx.listingImage.createMany({
            data: dto.images.map((img, idx) => ({
              listingId,
              url: img.url,
              publicId: img.publicId ?? null,
              altText: img.altText ?? null,
              sortOrder: idx,
              isPrimary: img.isPrimary ?? idx === 0,
            })),
          });
        }
      }

      if (
        listing.category === ListingCategory.STAY &&
        dto.hotel &&
        listing.hotelProperty
      ) {
        await tx.hotelProperty.update({
          where: { id: listing.hotelProperty.id },
          data: {
            ...(dto.hotel.accommodationType !== undefined
              ? { accommodationType: dto.hotel.accommodationType.trim() }
              : {}),
            ...(dto.hotel.starRating !== undefined
              ? { starRating: dto.hotel.starRating }
              : {}),
            ...(dto.hotel.checkInTime !== undefined
              ? { checkInTime: dto.hotel.checkInTime }
              : {}),
            ...(dto.hotel.checkOutTime !== undefined
              ? { checkOutTime: dto.hotel.checkOutTime }
              : {}),
          },
        });
        if (dto.hotel.amenities !== undefined) {
          await tx.hotelAmenity.deleteMany({
            where: { hotelPropertyId: listing.hotelProperty.id },
          });
          const amenities = this.uniqueTrimmed(dto.hotel.amenities).map(
            (name) => ({
              hotelPropertyId: listing.hotelProperty!.id,
              name,
            }),
          );
          if (amenities.length > 0) {
            await tx.hotelAmenity.createMany({ data: amenities });
          }
        }
      } else if (
        listing.category === ListingCategory.EXPLORE &&
        dto.tour &&
        listing.tourPackage
      ) {
        await tx.tourPackage.update({
          where: { id: listing.tourPackage.id },
          data: {
            ...(dto.tour.tourType !== undefined
              ? { tourType: dto.tour.tourType.trim() }
              : {}),
            ...(dto.tour.durationHours !== undefined
              ? { durationHours: dto.tour.durationHours }
              : {}),
            ...(dto.tour.durationDays !== undefined
              ? { durationDays: dto.tour.durationDays }
              : {}),
            ...(dto.tour.meetingPoint !== undefined
              ? { meetingPoint: dto.tour.meetingPoint.trim() }
              : {}),
            ...(dto.tour.itinerary !== undefined
              ? { itinerary: dto.tour.itinerary as Prisma.InputJsonValue }
              : {}),
            ...(dto.tour.minParticipants !== undefined
              ? { minParticipants: dto.tour.minParticipants }
              : {}),
            ...(dto.tour.maxParticipants !== undefined
              ? { maxParticipants: dto.tour.maxParticipants }
              : {}),
          },
        });
        if (
          dto.tour.inclusions !== undefined ||
          dto.tour.exclusions !== undefined
        ) {
          if (dto.tour.inclusions !== undefined) {
            await tx.tourPackageItem.deleteMany({
              where: {
                tourPackageId: listing.tourPackage.id,
                type: 'INCLUSION',
              },
            });
            const inc = this.uniqueTrimmed(dto.tour.inclusions).map(
              (description) => ({
                tourPackageId: listing.tourPackage!.id,
                type: 'INCLUSION' as const,
                description,
              }),
            );
            if (inc.length > 0) {
              await tx.tourPackageItem.createMany({ data: inc });
            }
          }
          if (dto.tour.exclusions !== undefined) {
            await tx.tourPackageItem.deleteMany({
              where: {
                tourPackageId: listing.tourPackage.id,
                type: 'EXCLUSION',
              },
            });
            const exc = this.uniqueTrimmed(dto.tour.exclusions).map(
              (description) => ({
                tourPackageId: listing.tourPackage!.id,
                type: 'EXCLUSION' as const,
                description,
              }),
            );
            if (exc.length > 0) {
              await tx.tourPackageItem.createMany({ data: exc });
            }
          }
        }
      } else if (
        listing.category === ListingCategory.MOVE &&
        dto.vehicle &&
        listing.vehicle
      ) {
        await tx.vehicle.update({
          where: { id: listing.vehicle.id },
          data: {
            ...(dto.vehicle.vehicleType !== undefined
              ? { vehicleType: dto.vehicle.vehicleType }
              : {}),
            ...(dto.vehicle.brand !== undefined
              ? { brand: dto.vehicle.brand.trim() }
              : {}),
            ...(dto.vehicle.model !== undefined
              ? { model: dto.vehicle.model.trim() }
              : {}),
            ...(dto.vehicle.year !== undefined
              ? { year: dto.vehicle.year }
              : {}),
            ...(dto.vehicle.transmission !== undefined
              ? { transmission: dto.vehicle.transmission }
              : {}),
            ...(dto.vehicle.seatCapacity !== undefined
              ? { seatCapacity: dto.vehicle.seatCapacity }
              : {}),
            ...(dto.vehicle.luggageCapacity !== undefined
              ? { luggageCapacity: dto.vehicle.luggageCapacity }
              : {}),
            ...(dto.vehicle.withDriver !== undefined
              ? { withDriver: dto.vehicle.withDriver }
              : {}),
            ...(dto.vehicle.dailyRate !== undefined
              ? { dailyRate: new Prisma.Decimal(dto.vehicle.dailyRate) }
              : {}),
          },
        });
        if (dto.vehicle.requirements !== undefined) {
          await tx.vehicleRequirement.deleteMany({
            where: { vehicleId: listing.vehicle.id },
          });
          const reqs = this.uniqueTrimmed(dto.vehicle.requirements).map(
            (requirement) => ({
              vehicleId: listing.vehicle!.id,
              requirement,
            }),
          );
          if (reqs.length > 0) {
            await tx.vehicleRequirement.createMany({ data: reqs });
          }
        }
        if (dto.vehicle.features !== undefined) {
          await tx.vehicleFeature.deleteMany({
            where: { vehicleId: listing.vehicle.id },
          });
          const feats = this.uniqueTrimmed(dto.vehicle.features).map((name) => ({
            vehicleId: listing.vehicle!.id,
            name,
          }));
          if (feats.length > 0) {
            await tx.vehicleFeature.createMany({ data: feats });
          }
        }
      }

      await tx.listing.update({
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

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'LISTING_UPDATED',
          entityType: 'Listing',
          entityId: listingId,
        },
        tx,
      );

      return tx.listing.findUnique({
        where: { id: listingId },
        include: LISTING_DETAIL_INCLUDE,
      });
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
      listing.publicationStatus !== PublicationStatus.REJECTED &&
      listing.publicationStatus !== PublicationStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'Only DRAFT, REJECTED, or ARCHIVED listings can be submitted for review',
      );
    }

    const updated = await this.prisma.listing.update({
      where: { id: listingId },
      data: { publicationStatus: PublicationStatus.PENDING_REVIEW },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'PARTNER',
      action: 'LISTING_SUBMITTED_FOR_REVIEW',
      entityType: 'Listing',
      entityId: listingId,
      oldValues: { publicationStatus: listing.publicationStatus },
      newValues: { publicationStatus: PublicationStatus.PENDING_REVIEW },
    });

    await this.notificationsService.notifyAdmins({
      type: NotificationType.LISTING_SUBMITTED,
      title: 'Listing Pending Moderation',
      message: `Listing "${updated.title}" (${updated.category}) was submitted by ${partner.businessName} for review.`,
      entityType: 'Listing',
      entityId: listingId,
      eventKey: `listing-submitted:${listingId}:${updated.updatedAt.getTime()}`,
      data: { listingId, category: updated.category },
    });

    return updated;
  }

  async archiveOrDeleteListing(userId: string, listingId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: { _count: { select: { bookings: true } } },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    if (
      listing.publicationStatus === PublicationStatus.DRAFT &&
      listing._count.bookings === 0
    ) {
      await this.prisma.listing.delete({ where: { id: listingId } });
      await this.auditService.log({
        actorId: userId,
        actorRole: 'PARTNER',
        action: 'LISTING_DELETED',
        entityType: 'Listing',
        entityId: listingId,
      });
      return { deleted: true, archived: false };
    }

    if (listing.publicationStatus === PublicationStatus.ARCHIVED) {
      return { deleted: false, archived: true, listing };
    }

    const archived = await this.prisma.listing.update({
      where: { id: listingId },
      data: { publicationStatus: PublicationStatus.ARCHIVED },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'PARTNER',
      action: 'LISTING_ARCHIVED',
      entityType: 'Listing',
      entityId: listingId,
      oldValues: { publicationStatus: listing.publicationStatus },
      newValues: { publicationStatus: PublicationStatus.ARCHIVED },
    });

    return { deleted: false, archived: true, listing: archived };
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

    const amenities = this.uniqueTrimmed(dto.amenities).map((name) => ({
      name,
    }));

    return this.prisma.roomType.create({
      data: {
        hotelPropertyId: listing.hotelProperty.id,
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        maxGuests: dto.maxGuests,
        bedType: dto.bedType ?? null,
        sizeSqm: dto.sizeSqm ?? null,
        basePrice: new Prisma.Decimal(dto.basePrice),
        ...(amenities.length > 0 ? { amenities: { create: amenities } } : {}),
      },
      include: { amenities: true },
    });
  }

  async updateRoomType(
    userId: string,
    listingId: string,
    roomTypeId: string,
    dto: UpdateRoomTypeDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const roomType = await this.prisma.roomType.findUnique({
      where: { id: roomTypeId },
      include: { hotelProperty: { include: { listing: true } } },
    });

    if (!roomType || roomType.hotelProperty.listingId !== listingId) {
      throw new NotFoundException('Room type not found for this listing');
    }
    if (roomType.hotelProperty.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.amenities !== undefined) {
        await tx.roomAmenity.deleteMany({ where: { roomTypeId } });
        const amenities = this.uniqueTrimmed(dto.amenities).map((name) => ({
          roomTypeId,
          name,
        }));
        if (amenities.length > 0) {
          await tx.roomAmenity.createMany({ data: amenities });
        }
      }

      return tx.roomType.update({
        where: { id: roomTypeId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description.trim() }
            : {}),
          ...(dto.maxGuests !== undefined ? { maxGuests: dto.maxGuests } : {}),
          ...(dto.bedType !== undefined ? { bedType: dto.bedType } : {}),
          ...(dto.sizeSqm !== undefined ? { sizeSqm: dto.sizeSqm } : {}),
          ...(dto.basePrice !== undefined
            ? { basePrice: new Prisma.Decimal(dto.basePrice) }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        include: { amenities: true },
      });
    });
  }

  // ==========================================
  // LISTING IMAGE MANAGEMENT
  // ==========================================

  async listListingImages(userId: string, listingId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      select: { id: true, partnerId: true },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    return this.prisma.listingImage.findMany({
      where: { listingId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async addListingImage(
    userId: string,
    listingId: string,
    dto: AddListingImageDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      select: { id: true, partnerId: true },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    const asset = await this.mediaService.verifyAndFetchListingAsset(
      partner.id,
      listing.id,
      dto.publicId,
      dto.url,
    );

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingCount = await tx.listingImage.count({
          where: { listingId },
        });
        const shouldBePrimary = dto.isPrimary === true || existingCount === 0;

        if (shouldBePrimary) {
          await tx.listingImage.updateMany({
            where: { listingId, isPrimary: true },
            data: { isPrimary: false },
          });
        }

        const created = await tx.listingImage.create({
          data: {
            listingId,
            url: asset.secureUrl,
            publicId: asset.publicId,
            format: asset.format,
            width: asset.width ?? null,
            height: asset.height ?? null,
            fileSize: asset.fileSize ?? null,
            altText: dto.altText?.trim() || null,
            sortOrder: dto.sortOrder ?? existingCount,
            isPrimary: shouldBePrimary,
          },
        });

        await this.auditService.log(
          {
            actorId: userId,
            actorRole: 'PARTNER',
            action: 'LISTING_IMAGE_ADDED',
            entityType: 'ListingImage',
            entityId: created.id,
            newValues: {
              listingId,
              publicId: created.publicId,
              isPrimary: created.isPrimary,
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
          'This image publicId is already attached to this listing',
        );
      }
      throw error;
    }
  }

  async updateListingImage(
    userId: string,
    listingId: string,
    imageId: string,
    dto: UpdateListingImageDto,
  ) {
    if (
      dto.altText === undefined &&
      dto.sortOrder === undefined &&
      dto.isPrimary === undefined
    ) {
      throw new BadRequestException('At least one field must be provided');
    }

    const partner = await this.getActivePartnerByUserId(userId);
    const image = await this.prisma.listingImage.findUnique({
      where: { id: imageId },
      include: { listing: { select: { id: true, partnerId: true } } },
    });
    if (!image || image.listingId !== listingId) {
      throw new NotFoundException('Listing image not found');
    }
    if (image.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.isPrimary === true) {
        await tx.listingImage.updateMany({
          where: { listingId, id: { not: imageId }, isPrimary: true },
          data: { isPrimary: false },
        });
      }

      const updated = await tx.listingImage.update({
        where: { id: imageId },
        data: {
          ...(dto.altText !== undefined
            ? { altText: dto.altText.trim() || null }
            : {}),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
          ...(dto.isPrimary !== undefined ? { isPrimary: dto.isPrimary } : {}),
        },
      });

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'LISTING_IMAGE_UPDATED',
          entityType: 'ListingImage',
          entityId: imageId,
          newValues: {
            listingId,
            sortOrder: updated.sortOrder,
            isPrimary: updated.isPrimary,
          },
        },
        tx,
      );

      return updated;
    });
  }

  async deleteListingImage(userId: string, listingId: string, imageId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const image = await this.prisma.listingImage.findUnique({
      where: { id: imageId },
      include: {
        listing: {
          select: { id: true, partnerId: true, publicationStatus: true },
        },
      },
    });
    if (!image || image.listingId !== listingId) {
      throw new NotFoundException('Listing image not found');
    }
    if (image.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this listing');
    }

    const totalImages = await this.prisma.listingImage.count({
      where: { listingId },
    });
    if (
      image.listing.publicationStatus === PublicationStatus.PUBLISHED &&
      totalImages <= 1
    ) {
      throw new BadRequestException(
        'Cannot delete the last image of a PUBLISHED listing',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const del = await tx.listingImage.deleteMany({
        where: { id: imageId, listingId },
      });
      if (del.count !== 1) {
        throw new NotFoundException('Listing image not found');
      }

      if (image.isPrimary) {
        const nextPrimary = await tx.listingImage.findFirst({
          where: { listingId },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        });
        if (nextPrimary) {
          await tx.listingImage.update({
            where: { id: nextPrimary.id },
            data: { isPrimary: true },
          });
        }
      }

      await this.auditService.log(
        {
          actorId: userId,
          actorRole: 'PARTNER',
          action: 'LISTING_IMAGE_DELETED',
          entityType: 'ListingImage',
          entityId: imageId,
          oldValues: { listingId, publicId: image.publicId },
        },
        tx,
      );
    });

    if (image.publicId) {
      const remainingRefs = await this.prisma.listingImage.count({
        where: { publicId: image.publicId },
      });
      if (remainingRefs === 0) {
        await this.mediaService.safeDeleteCloudinaryImage(image.publicId);
      }
    }

    return { deleted: true, id: imageId };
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

  private uniqueTrimmed(values?: string[]): string[] {
    if (!values || values.length === 0) {
      return [];
    }
    return [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0))];
  }
}
