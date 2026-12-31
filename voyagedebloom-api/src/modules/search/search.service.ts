import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ListingCategory,
  PartnerStatus,
  Prisma,
  PublicationStatus,
  TourDepartureStatus,
  VehicleStatus,
} from '@prisma/client';
import {
  buildPaginatedResult,
  type PaginationQueryDto,
} from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  DiscoveryRecommendationQueryDto,
  SearchListingsDto,
  SearchSortBy,
} from './dto/search-listings.dto.js';

const PUBLIC_LISTING_SELECT = {
  id: true,
  category: true,
  title: true,
  slug: true,
  shortDescription: true,
  basePrice: true,
  currency: true,
  dpType: true,
  dpValue: true,
  confirmationType: true,
  isFeatured: true,
  averageRating: true,
  reviewCount: true,
  createdAt: true,
  location: {
    select: {
      country: true,
      province: true,
      city: true,
      district: true,
      latitude: true,
      longitude: true,
    },
  },
  images: {
    select: {
      id: true,
      url: true,
      altText: true,
      isPrimary: true,
      sortOrder: true,
    },
    orderBy: { sortOrder: 'asc' as const },
    take: 3,
  },
  partner: {
    select: {
      id: true,
      businessName: true,
      slug: true,
      city: true,
      logoUrl: true,
      verificationStatus: true,
    },
  },
} satisfies Prisma.ListingSelect;

const SORT_WHITELIST: Record<
  SearchSortBy,
  Prisma.ListingOrderByWithRelationInput[]
> = {
  newest: [{ createdAt: 'desc' }],
  price_asc: [{ basePrice: 'asc' }, { createdAt: 'desc' }],
  price_desc: [{ basePrice: 'desc' }, { createdAt: 'desc' }],
  rating_desc: [{ averageRating: 'desc' }, { reviewCount: 'desc' }],
  featured: [{ isFeatured: 'desc' }, { averageRating: 'desc' }, { createdAt: 'desc' }],
};

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  private enumerateDates(startDate: Date, endDateExclusive: Date): Date[] {
    const start = new Date(
      Date.UTC(
        startDate.getUTCFullYear(),
        startDate.getUTCMonth(),
        startDate.getUTCDate(),
      ),
    );
    const end = new Date(
      Date.UTC(
        endDateExclusive.getUTCFullYear(),
        endDateExclusive.getUTCMonth(),
        endDateExclusive.getUTCDate(),
      ),
    );

    if (end <= start) {
      throw new BadRequestException('endDate must be after startDate');
    }

    const dates: Date[] = [];
    const cursor = new Date(start);
    while (cursor < end) {
      dates.push(new Date(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      if (dates.length > 90) {
        throw new BadRequestException(
          'Search date range cannot exceed 90 days',
        );
      }
    }
    return dates;
  }

  async searchListings(query: SearchListingsDto) {
    const andConditions: Prisma.ListingWhereInput[] = [
      { publicationStatus: PublicationStatus.PUBLISHED },
      { partner: { status: PartnerStatus.ACTIVE } },
    ];

    if (query.category) {
      andConditions.push({ category: query.category });
    }

    if (query.featured !== undefined) {
      andConditions.push({ isFeatured: query.featured });
    }

    if (query.q && query.q.trim().length > 0) {
      const term = query.q.trim();
      andConditions.push({
        OR: [
          { title: { contains: term } },
          { shortDescription: { contains: term } },
          { description: { contains: term } },
        ],
      });
    }

    if (query.city || query.province) {
      andConditions.push({
        location: {
          ...(query.city ? { city: { contains: query.city.trim() } } : {}),
          ...(query.province
            ? { province: { contains: query.province.trim() } }
            : {}),
        },
      });
    }

    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      andConditions.push({
        basePrice: {
          ...(query.minPrice !== undefined
            ? { gte: new Prisma.Decimal(query.minPrice) }
            : {}),
          ...(query.maxPrice !== undefined
            ? { lte: new Prisma.Decimal(query.maxPrice) }
            : {}),
        },
      });
    }

    if (query.minRating !== undefined) {
      andConditions.push({
        averageRating: { gte: new Prisma.Decimal(query.minRating) },
      });
    }

    // Category-specific filters (only applied when relevant)
    if (!query.category || query.category === ListingCategory.STAY) {
      const stayFilter = this.buildStayFilter(query);
      if (stayFilter) {
        andConditions.push(stayFilter);
      }
    }

    if (!query.category || query.category === ListingCategory.EXPLORE) {
      const exploreFilter = this.buildExploreFilter(query);
      if (exploreFilter) {
        andConditions.push(exploreFilter);
      }
    }

    if (!query.category || query.category === ListingCategory.MOVE) {
      const moveFilter = this.buildMoveFilter(query);
      if (moveFilter) {
        andConditions.push(moveFilter);
      }
    }

    if (query.startDate) {
      const start = new Date(query.startDate);
      const end = query.endDate ? new Date(query.endDate) : undefined;
      andConditions.push(
        await this.buildAvailabilityFilter(query, start, end),
      );
    }

    const where: Prisma.ListingWhereInput = { AND: andConditions };
    const orderBy = SORT_WHITELIST[query.sortBy ?? 'newest'];
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        orderBy,
        skip,
        take: query.limit,
        select: PUBLIC_LISTING_SELECT,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  private buildStayFilter(
    query: SearchListingsDto,
  ): Prisma.ListingWhereInput | null {
    const hasStayFilter =
      query.accommodationType !== undefined ||
      (query.amenities && query.amenities.length > 0) ||
      query.guests !== undefined;

    if (!hasStayFilter) {
      return null;
    }

    return {
      hotelProperty: {
        ...(query.accommodationType
          ? { accommodationType: query.accommodationType.trim() }
          : {}),
        ...(query.amenities && query.amenities.length > 0
          ? {
              AND: query.amenities.map((name) => ({
                amenities: { some: { name: { contains: name } } },
              })),
            }
          : {}),
        ...(query.guests !== undefined
          ? {
              roomTypes: {
                some: {
                  isActive: true,
                  maxGuests: { gte: query.guests },
                },
              },
            }
          : {}),
      },
    };
  }

  private buildExploreFilter(
    query: SearchListingsDto,
  ): Prisma.ListingWhereInput | null {
    const hasExploreFilter =
      query.tourType !== undefined ||
      query.maxDurationDays !== undefined ||
      query.participants !== undefined;

    if (!hasExploreFilter) {
      return null;
    }

    return {
      tourPackage: {
        ...(query.tourType ? { tourType: query.tourType.trim() } : {}),
        ...(query.maxDurationDays !== undefined
          ? { durationDays: { lte: query.maxDurationDays } }
          : {}),
        ...(query.participants !== undefined
          ? {
              minParticipants: { lte: query.participants },
              maxParticipants: { gte: query.participants },
            }
          : {}),
      },
    };
  }

  private buildMoveFilter(
    query: SearchListingsDto,
  ): Prisma.ListingWhereInput | null {
    const hasMoveFilter =
      query.seats !== undefined ||
      query.vehicleType !== undefined ||
      query.transmission !== undefined ||
      query.withDriver !== undefined;

    if (!hasMoveFilter) {
      return null;
    }

    return {
      vehicle: {
        status: VehicleStatus.ACTIVE,
        ...(query.seats !== undefined
          ? { seatCapacity: { gte: query.seats } }
          : {}),
        ...(query.vehicleType ? { vehicleType: query.vehicleType } : {}),
        ...(query.transmission ? { transmission: query.transmission } : {}),
        ...(query.withDriver !== undefined
          ? { withDriver: query.withDriver }
          : {}),
      },
    };
  }

  private async buildAvailabilityFilter(
    query: SearchListingsDto,
    start: Date,
    end?: Date,
  ): Promise<Prisma.ListingWhereInput> {
    const branches: Prisma.ListingWhereInput[] = [];

    if (!query.category || query.category === ListingCategory.STAY) {
      const checkOut = end ?? new Date(start.getTime() + 86_400_000);
      const dates = this.enumerateDates(start, checkOut);
      const requiredRooms = query.rooms ?? 1;

      const rows = await this.prisma.roomInventory.findMany({
        where: {
          date: { in: dates },
          isClosed: false,
        },
        select: {
          roomTypeId: true,
          totalRooms: true,
          bookedRooms: true,
        },
      });

      const validDayCountByRoomType = new Map<string, number>();
      for (const row of rows) {
        if (row.totalRooms - row.bookedRooms >= requiredRooms) {
          validDayCountByRoomType.set(
            row.roomTypeId,
            (validDayCountByRoomType.get(row.roomTypeId) ?? 0) + 1,
          );
        }
      }

      const availableRoomTypeIds = [...validDayCountByRoomType.entries()]
        .filter(([, count]) => count === dates.length)
        .map(([id]) => id);

      branches.push({
        category: ListingCategory.STAY,
        hotelProperty: {
          roomTypes: {
            some: {
              id: { in: availableRoomTypeIds },
              isActive: true,
              ...(query.guests !== undefined
                ? { maxGuests: { gte: query.guests } }
                : {}),
            },
          },
        },
      });
    }

    if (!query.category || query.category === ListingCategory.EXPLORE) {
      const requiredParticipants = query.participants ?? 1;
      const departures = await this.prisma.tourDeparture.findMany({
        where: {
          status: TourDepartureStatus.OPEN,
          departureDate: end ? { gte: start, lte: end } : { gte: start },
        },
        select: {
          tourPackageId: true,
          totalQuota: true,
          bookedQuota: true,
        },
      });

      const availableTourPackageIds = [
        ...new Set(
          departures
            .filter((d) => d.totalQuota - d.bookedQuota >= requiredParticipants)
            .map((d) => d.tourPackageId),
        ),
      ];

      branches.push({
        category: ListingCategory.EXPLORE,
        tourPackage: {
          id: { in: availableTourPackageIds },
        },
      });
    }

    if (!query.category || query.category === ListingCategory.MOVE) {
      const endDate = end ?? new Date(start.getTime() + 86_400_000);
      const dates = this.enumerateDates(start, endDate);

      const [availRows, maintenanceRows] = await Promise.all([
        this.prisma.vehicleAvailability.findMany({
          where: {
            date: { in: dates },
            isClosed: false,
          },
          select: {
            vehicleId: true,
            totalUnits: true,
            bookedUnits: true,
          },
        }),
        this.prisma.vehicleMaintenance.findMany({
          where: {
            isActive: true,
            startDate: { lte: endDate },
            endDate: { gte: start },
          },
          select: { vehicleId: true },
        }),
      ]);

      const blockedVehicleIds = new Set(
        maintenanceRows.map((m) => m.vehicleId),
      );
      const validDayCountByVehicle = new Map<string, number>();
      for (const row of availRows) {
        if (
          !blockedVehicleIds.has(row.vehicleId) &&
          row.totalUnits - row.bookedUnits >= 1
        ) {
          validDayCountByVehicle.set(
            row.vehicleId,
            (validDayCountByVehicle.get(row.vehicleId) ?? 0) + 1,
          );
        }
      }

      const availableVehicleIds = [...validDayCountByVehicle.entries()]
        .filter(([, count]) => count === dates.length)
        .map(([id]) => id);

      branches.push({
        category: ListingCategory.MOVE,
        vehicle: {
          id: { in: availableVehicleIds },
          status: VehicleStatus.ACTIVE,
        },
      });
    }

    return branches.length === 1 ? branches[0] : { OR: branches };
  }

  async getListingDetail(slugOrId: string) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        slugOrId,
      );

    const listing = await this.prisma.listing.findFirst({
      where: {
        publicationStatus: PublicationStatus.PUBLISHED,
        partner: { status: PartnerStatus.ACTIVE },
        ...(isUuid ? { id: slugOrId } : { slug: slugOrId }),
      },
      select: {
        id: true,
        category: true,
        title: true,
        slug: true,
        shortDescription: true,
        description: true,
        basePrice: true,
        currency: true,
        dpType: true,
        dpValue: true,
        confirmationType: true,
        isFeatured: true,
        averageRating: true,
        reviewCount: true,
        createdAt: true,
        location: {
          select: {
            country: true,
            province: true,
            city: true,
            district: true,
            address: true,
            postalCode: true,
            latitude: true,
            longitude: true,
          },
        },
        cancellationPolicy: {
          select: {
            id: true,
            name: true,
            description: true,
            freeCancelHoursBefore: true,
            refundPercentage: true,
          },
        },
        images: {
          select: {
            id: true,
            url: true,
            altText: true,
            sortOrder: true,
            isPrimary: true,
          },
          orderBy: { sortOrder: 'asc' },
        },
        partner: {
          select: {
            id: true,
            businessName: true,
            slug: true,
            city: true,
            province: true,
            logoUrl: true,
            verificationStatus: true,
          },
        },
        hotelProperty: {
          select: {
            id: true,
            accommodationType: true,
            starRating: true,
            checkInTime: true,
            checkOutTime: true,
            policies: true,
            amenities: { select: { id: true, name: true } },
            roomTypes: {
              where: { isActive: true },
              select: {
                id: true,
                name: true,
                description: true,
                maxGuests: true,
                bedType: true,
                sizeSqm: true,
                basePrice: true,
                amenities: { select: { id: true, name: true } },
              },
            },
          },
        },
        tourPackage: {
          select: {
            id: true,
            tourType: true,
            durationHours: true,
            durationDays: true,
            meetingPoint: true,
            itinerary: true,
            minParticipants: true,
            maxParticipants: true,
            items: { select: { id: true, type: true, description: true } },
            departures: {
              where: {
                status: TourDepartureStatus.OPEN,
                departureDate: { gte: new Date() },
              },
              select: {
                id: true,
                departureDate: true,
                startTime: true,
                totalQuota: true,
                bookedQuota: true,
                priceOverride: true,
                status: true,
              },
              orderBy: { departureDate: 'asc' },
              take: 20,
            },
          },
        },
        vehicle: {
          select: {
            id: true,
            vehicleType: true,
            brand: true,
            model: true,
            year: true,
            transmission: true,
            seatCapacity: true,
            luggageCapacity: true,
            withDriver: true,
            dailyRate: true,
            status: true,
            features: { select: { id: true, name: true } },
            requirements: { select: { id: true, requirement: true } },
          },
        },
        reviews: {
          where: { status: 'PUBLISHED' },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            rating: true,
            title: true,
            comment: true,
            partnerReply: true,
            partnerRepliedAt: true,
            createdAt: true,
            customer: {
              select: { id: true, fullName: true, avatarUrl: true },
            },
          },
        },
      },
    });

    if (!listing) {
      throw new NotFoundException('Published listing not found');
    }

    return listing;
  }

  async getFeaturedListings(query: PaginationQueryDto) {
    const where: Prisma.ListingWhereInput = {
      publicationStatus: PublicationStatus.PUBLISHED,
      partner: { status: PartnerStatus.ACTIVE },
      isFeatured: true,
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        orderBy: [{ averageRating: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: query.limit,
        select: PUBLIC_LISTING_SELECT,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getLatestListings(query: PaginationQueryDto) {
    const where: Prisma.ListingWhereInput = {
      publicationStatus: PublicationStatus.PUBLISHED,
      partner: { status: PartnerStatus.ACTIVE },
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        select: PUBLIC_LISTING_SELECT,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getByCategory(category: ListingCategory, query: PaginationQueryDto) {
    const where: Prisma.ListingWhereInput = {
      publicationStatus: PublicationStatus.PUBLISHED,
      partner: { status: PartnerStatus.ACTIVE },
      category,
    };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: query.limit,
        select: PUBLIC_LISTING_SELECT,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getLocationRecommendations(query: DiscoveryRecommendationQueryDto) {
    const where: Prisma.ListingWhereInput = {
      publicationStatus: PublicationStatus.PUBLISHED,
      partner: { status: PartnerStatus.ACTIVE },
      ...(query.category ? { category: query.category } : {}),
      ...(query.city || query.province
        ? {
            location: {
              ...(query.city ? { city: { contains: query.city.trim() } } : {}),
              ...(query.province
                ? { province: { contains: query.province.trim() } }
                : {}),
            },
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        orderBy: [
          { isFeatured: 'desc' },
          { averageRating: 'desc' },
          { createdAt: 'desc' },
        ],
        skip,
        take: query.limit,
        select: PUBLIC_LISTING_SELECT,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }
}
