import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ListingCategory,
  PartnerStatus,
  PartnerVerificationStatus,
  Prisma,
  PublicationStatus,
  TourDepartureStatus,
  VehicleStatus,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  AdminInventoryQueryDto,
  CheckAvailabilityQueryDto,
  CreateTourDepartureDto,
  CreateTourScheduleDto,
  CreateVehicleMaintenanceDto,
  DateBlockDto,
  InventoryOverviewQueryDto,
  UpdateTourDepartureDto,
  UpdateTourScheduleDto,
  UpsertRoomInventoryDto,
  UpsertVehicleAvailabilityDto,
} from './dto/inventory.dto.js';

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  enumerateDates(startDate: Date, endDateExclusive: Date): Date[] {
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
      throw new BadRequestException(
        'endDate/checkOutDate must be after startDate/checkInDate',
      );
    }

    const dates: Date[] = [];
    const cursor = new Date(start);
    while (cursor < end) {
      dates.push(new Date(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      if (dates.length > 365) {
        throw new BadRequestException('Date range cannot exceed 365 days');
      }
    }
    return dates;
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
        'Suspended or inactive partner cannot manage inventory',
      );
    }
    return partner;
  }

  async listPartnerInventory(
    userId: string,
    query: InventoryOverviewQueryDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const skip = (query.page - 1) * query.limit;

    const where: Prisma.ListingWhereInput = {
      partnerId: partner.id,
      ...(query.category ? { category: query.category } : {}),
      ...(query.listingId ? { id: query.listingId } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        select: {
          id: true,
          title: true,
          category: true,
          publicationStatus: true,
          hotelProperty: {
            include: {
              roomTypes: {
                include: {
                  inventories: {
                    where: { date: { gte: new Date() } },
                    orderBy: { date: 'asc' },
                    take: 30,
                  },
                },
              },
            },
          },
          tourPackage: {
            include: {
              schedules: true,
              departures: {
                where: { departureDate: { gte: new Date() } },
                orderBy: { departureDate: 'asc' },
                take: 30,
              },
            },
          },
          vehicle: {
            include: {
              availabilities: {
                where: { date: { gte: new Date() } },
                orderBy: { date: 'asc' },
                take: 30,
              },
              maintenances: {
                where: { isActive: true, endDate: { gte: new Date() } },
                orderBy: { startDate: 'asc' },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async upsertRoomInventory(
    userId: string,
    roomTypeId: string,
    dto: UpsertRoomInventoryDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const roomType = await this.prisma.roomType.findUnique({
      where: { id: roomTypeId },
      include: {
        hotelProperty: { include: { listing: true } },
      },
    });
    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    if (roomType.hotelProperty.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this room type');
    }

    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    const endExclusive = new Date(end);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(start, endExclusive);

    const existingRows = await this.prisma.roomInventory.findMany({
      where: { roomTypeId, date: { in: dates } },
    });
    for (const row of existingRows) {
      if (dto.totalRooms < row.bookedRooms) {
        throw new BadRequestException(
          `totalRooms (${dto.totalRooms}) cannot be less than bookedRooms (${row.bookedRooms}) on ${row.date.toISOString().slice(0, 10)}`,
        );
      }
    }

    const results = await this.prisma.$transaction(
      dates.map((date) =>
        this.prisma.roomInventory.upsert({
          where: { roomTypeId_date: { roomTypeId, date } },
          update: {
            totalRooms: dto.totalRooms,
            priceOverride:
              dto.priceOverride !== undefined
                ? new Prisma.Decimal(dto.priceOverride)
                : undefined,
            isClosed: dto.isClosed ?? false,
          },
          create: {
            roomTypeId,
            date,
            totalRooms: dto.totalRooms,
            priceOverride:
              dto.priceOverride !== undefined
                ? new Prisma.Decimal(dto.priceOverride)
                : null,
            isClosed: dto.isClosed ?? false,
          },
        }),
      ),
    );

    return { updatedDays: results.length };
  }

  async setRoomDatesBlocked(
    userId: string,
    roomTypeId: string,
    dto: DateBlockDto,
    isClosed: boolean,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const roomType = await this.prisma.roomType.findUnique({
      where: { id: roomTypeId },
      include: { hotelProperty: { include: { listing: true } } },
    });
    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    if (roomType.hotelProperty.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this room type');
    }

    const start = new Date(dto.startDate);
    const endExclusive = new Date(dto.endDate);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(start, endExclusive);

    const results = await this.prisma.$transaction(
      dates.map((date) =>
        this.prisma.roomInventory.upsert({
          where: { roomTypeId_date: { roomTypeId, date } },
          update: { isClosed },
          create: {
            roomTypeId,
            date,
            totalRooms: 0,
            isClosed,
          },
        }),
      ),
    );

    return { updatedDays: results.length, isClosed };
  }

  async createTourSchedule(
    userId: string,
    tourPackageId: string,
    dto: CreateTourScheduleDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const tourPackage = await this.prisma.tourPackage.findUnique({
      where: { id: tourPackageId },
      include: { listing: true },
    });
    if (!tourPackage) {
      throw new NotFoundException('Tour package not found');
    }
    if (tourPackage.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this tour package');
    }

    return this.prisma.tourSchedule.create({
      data: {
        tourPackageId,
        title: dto.title.trim(),
        daysOfWeek: dto.daysOfWeek as Prisma.InputJsonValue,
        startTime: dto.startTime.trim(),
        isActive: dto.isActive ?? true,
      },
    });
  }

  async updateTourSchedule(
    userId: string,
    scheduleId: string,
    dto: UpdateTourScheduleDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const schedule = await this.prisma.tourSchedule.findUnique({
      where: { id: scheduleId },
      include: { tourPackage: { include: { listing: true } } },
    });
    if (!schedule) {
      throw new NotFoundException('Tour schedule not found');
    }
    if (schedule.tourPackage.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this tour schedule');
    }

    return this.prisma.tourSchedule.update({
      where: { id: scheduleId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.daysOfWeek !== undefined
          ? { daysOfWeek: dto.daysOfWeek as Prisma.InputJsonValue }
          : {}),
        ...(dto.startTime !== undefined
          ? { startTime: dto.startTime.trim() }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async createTourDeparture(
    userId: string,
    tourPackageId: string,
    dto: CreateTourDepartureDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const tourPackage = await this.prisma.tourPackage.findUnique({
      where: { id: tourPackageId },
      include: { listing: true },
    });
    if (!tourPackage) {
      throw new NotFoundException('Tour package not found');
    }
    if (tourPackage.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this tour package');
    }
    if (dto.totalQuota > tourPackage.maxParticipants) {
      throw new BadRequestException(
        `totalQuota (${dto.totalQuota}) cannot exceed tour maxParticipants (${tourPackage.maxParticipants})`,
      );
    }

    return this.prisma.tourDeparture.create({
      data: {
        tourPackageId,
        scheduleId: dto.scheduleId ?? null,
        departureDate: new Date(dto.departureDate),
        startTime: dto.startTime.trim(),
        totalQuota: dto.totalQuota,
        priceOverride:
          dto.priceOverride !== undefined
            ? new Prisma.Decimal(dto.priceOverride)
            : null,
        status: TourDepartureStatus.OPEN,
      },
    });
  }

  async updateTourDeparture(
    userId: string,
    departureId: string,
    dto: UpdateTourDepartureDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const departure = await this.prisma.tourDeparture.findUnique({
      where: { id: departureId },
      include: { tourPackage: { include: { listing: true } } },
    });
    if (!departure) {
      throw new NotFoundException('Tour departure not found');
    }
    if (departure.tourPackage.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this tour departure');
    }
    if (
      dto.totalQuota !== undefined &&
      dto.totalQuota < departure.bookedQuota
    ) {
      throw new BadRequestException(
        `totalQuota (${dto.totalQuota}) cannot be less than bookedQuota (${departure.bookedQuota})`,
      );
    }

    const nextQuota = dto.totalQuota ?? departure.totalQuota;
    let nextStatus = dto.status ?? departure.status;
    if (
      dto.status === undefined &&
      departure.status === TourDepartureStatus.FULL &&
      nextQuota > departure.bookedQuota
    ) {
      nextStatus = TourDepartureStatus.OPEN;
    }

    return this.prisma.tourDeparture.update({
      where: { id: departureId },
      data: {
        ...(dto.totalQuota !== undefined ? { totalQuota: dto.totalQuota } : {}),
        ...(dto.priceOverride !== undefined
          ? { priceOverride: new Prisma.Decimal(dto.priceOverride) }
          : {}),
        status: nextStatus,
      },
    });
  }

  async upsertVehicleAvailability(
    userId: string,
    vehicleId: string,
    dto: UpsertVehicleAvailabilityDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { listing: true },
    });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    const endExclusive = new Date(end);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(start, endExclusive);

    const existingRows = await this.prisma.vehicleAvailability.findMany({
      where: { vehicleId, date: { in: dates } },
    });
    for (const row of existingRows) {
      if (dto.totalUnits < row.bookedUnits) {
        throw new BadRequestException(
          `totalUnits (${dto.totalUnits}) cannot be less than bookedUnits (${row.bookedUnits}) on ${row.date.toISOString().slice(0, 10)}`,
        );
      }
    }

    const results = await this.prisma.$transaction(
      dates.map((date) =>
        this.prisma.vehicleAvailability.upsert({
          where: { vehicleId_date: { vehicleId, date } },
          update: {
            totalUnits: dto.totalUnits,
            priceOverride:
              dto.priceOverride !== undefined
                ? new Prisma.Decimal(dto.priceOverride)
                : undefined,
            isClosed: dto.isClosed ?? false,
          },
          create: {
            vehicleId,
            date,
            totalUnits: dto.totalUnits,
            priceOverride:
              dto.priceOverride !== undefined
                ? new Prisma.Decimal(dto.priceOverride)
                : null,
            isClosed: dto.isClosed ?? false,
          },
        }),
      ),
    );

    return { updatedDays: results.length };
  }

  async setVehicleDatesBlocked(
    userId: string,
    vehicleId: string,
    dto: DateBlockDto,
    isClosed: boolean,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { listing: true },
    });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    const start = new Date(dto.startDate);
    const endExclusive = new Date(dto.endDate);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(start, endExclusive);

    const results = await this.prisma.$transaction(
      dates.map((date) =>
        this.prisma.vehicleAvailability.upsert({
          where: { vehicleId_date: { vehicleId, date } },
          update: { isClosed },
          create: {
            vehicleId,
            date,
            totalUnits: 0,
            isClosed,
          },
        }),
      ),
    );

    return { updatedDays: results.length, isClosed };
  }

  async updateVehicleStatus(
    userId: string,
    vehicleId: string,
    status: VehicleStatus,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { listing: true },
    });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    return this.prisma.vehicle.update({
      where: { id: vehicleId },
      data: { status },
    });
  }

  async createVehicleMaintenance(
    userId: string,
    vehicleId: string,
    dto: CreateVehicleMaintenanceDto,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { listing: true },
    });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    const endExclusive = new Date(endDate);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(startDate, endExclusive);

    const bookedConflict = await this.prisma.vehicleAvailability.findFirst({
      where: {
        vehicleId,
        date: { in: dates },
        bookedUnits: { gt: 0 },
      },
    });
    if (bookedConflict) {
      throw new ConflictException(
        `Cannot schedule maintenance on ${bookedConflict.date.toISOString().slice(0, 10)} because units are already booked`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const maintenance = await tx.vehicleMaintenance.create({
        data: {
          vehicleId,
          startDate,
          endDate,
          reason: dto.reason?.trim() ?? null,
        },
      });

      for (const date of dates) {
        await tx.vehicleAvailability.upsert({
          where: { vehicleId_date: { vehicleId, date } },
          update: { isClosed: true },
          create: {
            vehicleId,
            date,
            totalUnits: 0,
            isClosed: true,
          },
        });
      }

      return maintenance;
    });
  }

  async listVehicleMaintenances(userId: string, vehicleId: string) {
    const partner = await this.getActivePartnerByUserId(userId);
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { listing: true },
    });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    return this.prisma.vehicleMaintenance.findMany({
      where: { vehicleId },
      orderBy: { startDate: 'asc' },
    });
  }

  async cancelVehicleMaintenance(
    userId: string,
    vehicleId: string,
    maintenanceId: string,
  ) {
    const partner = await this.getActivePartnerByUserId(userId);
    const maintenance = await this.prisma.vehicleMaintenance.findUnique({
      where: { id: maintenanceId },
      include: { vehicle: { include: { listing: true } } },
    });
    if (!maintenance || maintenance.vehicleId !== vehicleId) {
      throw new NotFoundException('Maintenance schedule not found');
    }
    if (maintenance.vehicle.listing.partnerId !== partner.id) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    return this.prisma.vehicleMaintenance.update({
      where: { id: maintenanceId },
      data: { isActive: false },
    });
  }

  // ==========================================
  // PUBLIC AVAILABILITY CHECK (READ-ONLY)
  // ==========================================

  async checkPublicAvailability(
    listingId: string,
    query: CheckAvailabilityQueryDto,
  ) {
    const listing = await this.prisma.listing.findFirst({
      where: { id: listingId, publicationStatus: PublicationStatus.PUBLISHED },
      include: {
        hotelProperty: { include: { roomTypes: { where: { isActive: true } } } },
        tourPackage: true,
        vehicle: true,
      },
    });
    if (!listing) {
      throw new NotFoundException('Published listing not found');
    }

    const quantity = query.quantity ?? 1;

    if (listing.category === ListingCategory.STAY && listing.hotelProperty) {
      if (!query.startDate || !query.endDate) {
        return {
          listingId: listing.id,
          category: listing.category,
          roomTypes: listing.hotelProperty.roomTypes,
        };
      }
      const dates = this.enumerateDates(
        new Date(query.startDate),
        new Date(query.endDate),
      );
      const targetRoomTypes = query.roomTypeId
        ? listing.hotelProperty.roomTypes.filter((r) => r.id === query.roomTypeId)
        : listing.hotelProperty.roomTypes;

      const roomTypes = await Promise.all(
        targetRoomTypes.map(async (rt) => {
          const rows = await this.prisma.roomInventory.findMany({
            where: { roomTypeId: rt.id, date: { in: dates } },
          });
          const rowMap = new Map(
            rows.map((r) => [r.date.toISOString().slice(0, 10), r]),
          );
          let available = true;
          let estimatedTotal = new Prisma.Decimal(0);
          const breakdown = dates.map((d) => {
            const key = d.toISOString().slice(0, 10);
            const inv = rowMap.get(key);
            const remaining =
              inv && !inv.isClosed ? Math.max(0, inv.totalRooms - inv.bookedRooms) : 0;
            if (remaining < quantity) {
              available = false;
            }
            const unitPrice = inv?.priceOverride ?? rt.basePrice;
            estimatedTotal = estimatedTotal.add(unitPrice.mul(quantity));
            return {
              date: key,
              remainingRooms: remaining,
              isClosed: inv?.isClosed ?? true,
              unitPrice: unitPrice.toString(),
            };
          });
          return {
            roomTypeId: rt.id,
            name: rt.name,
            maxGuests: rt.maxGuests,
            available,
            estimatedTotal: estimatedTotal.toString(),
            breakdown,
          };
        }),
      );

      return { listingId: listing.id, category: listing.category, roomTypes };
    }

    if (listing.category === ListingCategory.EXPLORE && listing.tourPackage) {
      const departures = await this.prisma.tourDeparture.findMany({
        where: {
          tourPackageId: listing.tourPackage.id,
          ...(query.tourDepartureId ? { id: query.tourDepartureId } : {}),
          ...(query.startDate
            ? {
                departureDate: {
                  gte: new Date(query.startDate),
                  ...(query.endDate ? { lte: new Date(query.endDate) } : {}),
                },
              }
            : { departureDate: { gte: new Date() } }),
        },
        orderBy: { departureDate: 'asc' },
      });

      const validParticipants =
        quantity >= listing.tourPackage.minParticipants &&
        quantity <= listing.tourPackage.maxParticipants;

      return {
        listingId: listing.id,
        category: listing.category,
        minParticipants: listing.tourPackage.minParticipants,
        maxParticipants: listing.tourPackage.maxParticipants,
        validParticipants,
        departures: departures.map((dep) => {
          const remainingQuota = Math.max(0, dep.totalQuota - dep.bookedQuota);
          const unitPrice = dep.priceOverride ?? listing.basePrice;
          return {
            id: dep.id,
            departureDate: dep.departureDate.toISOString().slice(0, 10),
            startTime: dep.startTime,
            status: dep.status,
            remainingQuota,
            available:
              validParticipants &&
              dep.status === TourDepartureStatus.OPEN &&
              remainingQuota >= quantity,
            unitPrice: unitPrice.toString(),
            estimatedTotal: unitPrice.mul(quantity).toString(),
          };
        }),
      };
    }

    if (listing.category === ListingCategory.MOVE && listing.vehicle) {
      if (listing.vehicle.status !== VehicleStatus.ACTIVE) {
        return {
          listingId: listing.id,
          category: listing.category,
          vehicleStatus: listing.vehicle.status,
          available: false,
          reason: `Vehicle is currently ${listing.vehicle.status}`,
        };
      }
      if (!query.startDate || !query.endDate) {
        return {
          listingId: listing.id,
          category: listing.category,
          vehicleId: listing.vehicle.id,
          vehicleStatus: listing.vehicle.status,
          dailyRate: listing.vehicle.dailyRate.toString(),
        };
      }

      const start = new Date(query.startDate);
      const end = new Date(query.endDate);
      const dates = this.enumerateDates(start, end);
      const [rows, maintenances] = await Promise.all([
        this.prisma.vehicleAvailability.findMany({
          where: { vehicleId: listing.vehicle.id, date: { in: dates } },
        }),
        this.prisma.vehicleMaintenance.findMany({
          where: {
            vehicleId: listing.vehicle.id,
            isActive: true,
            startDate: { lte: end },
            endDate: { gte: start },
          },
        }),
      ]);

      const rowMap = new Map(
        rows.map((r) => [r.date.toISOString().slice(0, 10), r]),
      );
      let available = maintenances.length === 0;
      let estimatedTotal = new Prisma.Decimal(0);
      const breakdown = dates.map((d) => {
        const key = d.toISOString().slice(0, 10);
        const avail = rowMap.get(key);
        const remaining =
          avail && !avail.isClosed
            ? Math.max(0, avail.totalUnits - avail.bookedUnits)
            : 0;
        if (remaining < quantity) {
          available = false;
        }
        const unitPrice = avail?.priceOverride ?? listing.vehicle!.dailyRate;
        estimatedTotal = estimatedTotal.add(unitPrice.mul(quantity));
        return {
          date: key,
          remainingUnits: remaining,
          isClosed: avail?.isClosed ?? true,
          unitPrice: unitPrice.toString(),
        };
      });

      return {
        listingId: listing.id,
        category: listing.category,
        vehicleId: listing.vehicle.id,
        vehicleStatus: listing.vehicle.status,
        available,
        estimatedTotal: estimatedTotal.toString(),
        breakdown,
      };
    }

    return { listingId: listing.id, category: listing.category, available: false };
  }

  // ==========================================
  // ADMIN INVENTORY MONITORING
  // ==========================================

  async listAdminInventory(query: AdminInventoryQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.ListingWhereInput = {
      ...(query.partnerId ? { partnerId: query.partnerId } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.listingId ? { id: query.listingId } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        select: {
          id: true,
          title: true,
          category: true,
          publicationStatus: true,
          partner: { select: { id: true, businessName: true, status: true } },
          hotelProperty: {
            select: {
              id: true,
              roomTypes: { select: { id: true, name: true, isActive: true } },
            },
          },
          tourPackage: {
            select: {
              id: true,
              departures: {
                where: { departureDate: { gte: new Date() } },
                orderBy: { departureDate: 'asc' },
                take: 10,
              },
            },
          },
          vehicle: {
            select: {
              id: true,
              brand: true,
              model: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.listing.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.limit);
  }

  async getAdminListingInventoryDetail(listingId: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: {
        partner: { select: { id: true, businessName: true, status: true } },
        hotelProperty: {
          include: {
            roomTypes: {
              include: {
                inventories: { orderBy: { date: 'asc' }, take: 60 },
              },
            },
          },
        },
        tourPackage: {
          include: {
            schedules: true,
            departures: { orderBy: { departureDate: 'asc' }, take: 60 },
          },
        },
        vehicle: {
          include: {
            availabilities: { orderBy: { date: 'asc' }, take: 60 },
            maintenances: { orderBy: { startDate: 'asc' } },
          },
        },
      },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    return listing;
  }

  // ==========================================
  // TRANSACTIONAL RESERVATION HELPERS (FOR BOOKING)
  // ==========================================

  async quoteAndOptionallyReserveStay(
    tx: Prisma.TransactionClient,
    roomTypeId: string,
    checkInDate: Date,
    checkOutDate: Date,
    quantity: number,
    lockInventory: boolean,
  ): Promise<Prisma.Decimal> {
    const roomType = await tx.roomType.findUnique({
      where: { id: roomTypeId },
    });
    if (!roomType || !roomType.isActive) {
      throw new NotFoundException('Room type not found or inactive');
    }

    const dates = this.enumerateDates(checkInDate, checkOutDate);
    let total = new Prisma.Decimal(0);

    for (const date of dates) {
      const inv = await tx.roomInventory.findUnique({
        where: { roomTypeId_date: { roomTypeId, date } },
      });

      if (!inv || inv.isClosed || inv.totalRooms - inv.bookedRooms < quantity) {
        throw new ConflictException(
          `Insufficient room availability on ${date.toISOString().slice(0, 10)}`,
        );
      }

      if (lockInventory) {
        const dateStr = date.toISOString().slice(0, 10);
        const updated = await tx.$executeRaw`
          UPDATE room_inventories
          SET booked_rooms = booked_rooms + ${quantity}
          WHERE room_type_id = ${roomTypeId}
            AND date = ${dateStr}
            AND is_closed = false
            AND (total_rooms - booked_rooms) >= ${quantity}
        `;
        if (updated !== 1) {
          throw new ConflictException(
            `Room availability changed concurrently on ${dateStr}`,
          );
        }
      }

      const nightPrice = inv.priceOverride ?? roomType.basePrice;
      total = total.add(nightPrice.mul(quantity));
    }

    return total;
  }

  async releaseStayRooms(
    tx: Prisma.TransactionClient,
    roomTypeId: string,
    checkInDate: Date,
    checkOutDate: Date,
    quantity: number,
  ): Promise<void> {
    const dates = this.enumerateDates(checkInDate, checkOutDate);
    for (const date of dates) {
      const dateStr = date.toISOString().slice(0, 10);
      await tx.$executeRaw`
        UPDATE room_inventories
        SET booked_rooms = GREATEST(0, booked_rooms - ${quantity})
        WHERE room_type_id = ${roomTypeId}
          AND date = ${dateStr}
      `;
    }
  }

  async quoteAndOptionallyReserveTour(
    tx: Prisma.TransactionClient,
    tourDepartureId: string,
    basePrice: Prisma.Decimal,
    quantity: number,
    lockInventory: boolean,
  ): Promise<Prisma.Decimal> {
    const departure = await tx.tourDeparture.findUnique({
      where: { id: tourDepartureId },
      include: { tourPackage: true },
    });
    if (!departure) {
      throw new NotFoundException('Tour departure not found');
    }
    if (
      quantity < departure.tourPackage.minParticipants ||
      quantity > departure.tourPackage.maxParticipants
    ) {
      throw new BadRequestException(
        `Participants must be between ${departure.tourPackage.minParticipants} and ${departure.tourPackage.maxParticipants}`,
      );
    }
    if (
      departure.status !== TourDepartureStatus.OPEN ||
      departure.totalQuota - departure.bookedQuota < quantity
    ) {
      throw new ConflictException('Insufficient tour departure quota');
    }

    if (lockInventory) {
      const updated = await tx.$executeRaw`
        UPDATE tour_departures
        SET booked_quota = booked_quota + ${quantity},
            status = CASE
              WHEN booked_quota + ${quantity} >= total_quota THEN 'FULL'
              ELSE status
            END
        WHERE id = ${tourDepartureId}
          AND status = 'OPEN'
          AND (total_quota - booked_quota) >= ${quantity}
      `;
      if (updated !== 1) {
        throw new ConflictException('Tour departure quota changed concurrently');
      }
    }

    const unitPrice = departure.priceOverride ?? basePrice;
    return unitPrice.mul(quantity);
  }

  async releaseTourDeparture(
    tx: Prisma.TransactionClient,
    tourDepartureId: string,
    quantity: number,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE tour_departures
      SET booked_quota = GREATEST(0, booked_quota - ${quantity}),
          status = CASE
            WHEN status = 'FULL' AND GREATEST(0, booked_quota - ${quantity}) < total_quota
              THEN 'OPEN'
            ELSE status
          END
      WHERE id = ${tourDepartureId}
    `;
  }

  async quoteAndOptionallyReserveVehicle(
    tx: Prisma.TransactionClient,
    vehicleId: string,
    startDate: Date,
    endDate: Date,
    quantity: number,
    lockInventory: boolean,
  ): Promise<Prisma.Decimal> {
    const vehicle = await tx.vehicle.findUnique({ where: { id: vehicleId } });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.status !== VehicleStatus.ACTIVE) {
      throw new ConflictException(
        `Vehicle cannot be booked while status is ${vehicle.status}`,
      );
    }

    const maintenanceConflict = await tx.vehicleMaintenance.findFirst({
      where: {
        vehicleId,
        isActive: true,
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
    });
    if (maintenanceConflict) {
      throw new ConflictException(
        'Vehicle is scheduled for maintenance during the selected dates',
      );
    }

    const dates = this.enumerateDates(startDate, endDate);
    let total = new Prisma.Decimal(0);

    for (const date of dates) {
      const avail = await tx.vehicleAvailability.findUnique({
        where: { vehicleId_date: { vehicleId, date } },
      });

      if (
        !avail ||
        avail.isClosed ||
        avail.totalUnits - avail.bookedUnits < quantity
      ) {
        throw new ConflictException(
          `Insufficient vehicle units on ${date.toISOString().slice(0, 10)}`,
        );
      }

      if (lockInventory) {
        const dateStr = date.toISOString().slice(0, 10);
        const updated = await tx.$executeRaw`
          UPDATE vehicle_availabilities
          SET booked_units = booked_units + ${quantity}
          WHERE vehicle_id = ${vehicleId}
            AND date = ${dateStr}
            AND is_closed = false
            AND (total_units - booked_units) >= ${quantity}
        `;
        if (updated !== 1) {
          throw new ConflictException(
            `Vehicle availability changed concurrently on ${dateStr}`,
          );
        }
      }

      const dayRate = avail.priceOverride ?? vehicle.dailyRate;
      total = total.add(dayRate.mul(quantity));
    }

    return total;
  }

  async releaseVehicleUnits(
    tx: Prisma.TransactionClient,
    vehicleId: string,
    startDate: Date,
    endDate: Date,
    quantity: number,
  ): Promise<void> {
    const dates = this.enumerateDates(startDate, endDate);
    for (const date of dates) {
      const dateStr = date.toISOString().slice(0, 10);
      await tx.$executeRaw`
        UPDATE vehicle_availabilities
        SET booked_units = GREATEST(0, booked_units - ${quantity})
        WHERE vehicle_id = ${vehicleId}
          AND date = ${dateStr}
      `;
    }
  }
}
