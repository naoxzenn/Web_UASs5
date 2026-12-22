import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PublicationStatus } from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { SearchListingsDto } from './dto/search-listings.dto.js';

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async searchListings(query: SearchListingsDto) {
    const where: Prisma.ListingWhereInput = {
      publicationStatus: PublicationStatus.PUBLISHED,
    };

    if (query.category) {
      where.category = query.category;
    }

    if (query.featured !== undefined) {
      where.isFeatured = query.featured;
    }

    if (query.q && query.q.trim().length > 0) {
      const term = query.q.trim();
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { shortDescription: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
      ];
    }

    if (query.city || query.province) {
      where.location = {
        ...(query.city
          ? { city: { contains: query.city.trim(), mode: 'insensitive' } }
          : {}),
        ...(query.province
          ? {
              province: {
                contains: query.province.trim(),
                mode: 'insensitive',
              },
            }
          : {}),
      };
    }

    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      where.basePrice = {
        ...(query.minPrice !== undefined
          ? { gte: new Prisma.Decimal(query.minPrice) }
          : {}),
        ...(query.maxPrice !== undefined
          ? { lte: new Prisma.Decimal(query.maxPrice) }
          : {}),
      };
    }

    if (query.startDate) {
      const start = new Date(query.startDate);
      const end = query.endDate ? new Date(query.endDate) : start;
      where.AND = [
        {
          OR: [
            {
              hotelProperty: {
                roomTypes: {
                  some: {
                    isActive: true,
                    inventories: {
                      some: {
                        date: { gte: start, lte: end },
                        isClosed: false,
                      },
                    },
                  },
                },
              },
            },
            {
              tourPackage: {
                departures: {
                  some: {
                    departureDate: { gte: start, lte: end },
                    status: 'OPEN',
                  },
                },
              },
            },
            {
              vehicle: {
                availabilities: {
                  some: {
                    date: { gte: start, lte: end },
                    isClosed: false,
                  },
                },
              },
            },
          ],
        },
      ];
    }

    let orderBy: Prisma.ListingOrderByWithRelationInput = { createdAt: 'desc' };
    if (query.sortBy === 'price_asc') {
      orderBy = { basePrice: 'asc' };
    } else if (query.sortBy === 'price_desc') {
      orderBy = { basePrice: 'desc' };
    } else if (query.sortBy === 'rating_desc') {
      orderBy = { averageRating: 'desc' };
    }

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        orderBy,
        skip,
        take: query.limit,
        include: {
          location: true,
          images: { orderBy: { sortOrder: 'asc' }, take: 3 },
          partner: {
            select: { id: true, businessName: true, slug: true },
          },
        },
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getListingDetail(slugOrId: string) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        slugOrId,
      );

    const listing = await this.prisma.listing.findFirst({
      where: {
        publicationStatus: PublicationStatus.PUBLISHED,
        ...(isUuid ? { id: slugOrId } : { slug: slugOrId }),
      },
      include: {
        location: true,
        cancellationPolicy: true,
        images: { orderBy: { sortOrder: 'asc' } },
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
        hotelProperty: {
          include: {
            roomTypes: { where: { isActive: true } },
          },
        },
        tourPackage: {
          include: {
            departures: {
              where: { status: 'OPEN', departureDate: { gte: new Date() } },
              orderBy: { departureDate: 'asc' },
              take: 20,
            },
          },
        },
        vehicle: true,
        reviews: {
          where: { status: 'PUBLISHED' },
          orderBy: { createdAt: 'desc' },
          take: 10,
          include: {
            customer: { select: { id: true, fullName: true, avatarUrl: true } },
          },
        },
      },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    return listing;
  }
}
