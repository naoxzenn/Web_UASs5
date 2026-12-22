import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TourDepartureStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  CreateTourDepartureDto,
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
      throw new BadRequestException('endDate/checkOutDate must be after startDate/checkInDate');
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

  async upsertRoomInventory(
    userId: string,
    roomTypeId: string,
    dto: UpsertRoomInventoryDto,
  ) {
    const roomType = await this.prisma.roomType.findUnique({
      where: { id: roomTypeId },
      include: {
        hotelProperty: { include: { listing: { include: { partner: true } } } },
      },
    });
    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    if (roomType.hotelProperty.listing.partner.userId !== userId) {
      throw new ForbiddenException('You do not own this room type');
    }

    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    // Inclusive end date for partner inventory setup
    const endExclusive = new Date(end);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(start, endExclusive);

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

  async createTourDeparture(
    userId: string,
    tourPackageId: string,
    dto: CreateTourDepartureDto,
  ) {
    const tourPackage = await this.prisma.tourPackage.findUnique({
      where: { id: tourPackageId },
      include: { listing: { include: { partner: true } } },
    });
    if (!tourPackage) {
      throw new NotFoundException('Tour package not found');
    }
    if (tourPackage.listing.partner.userId !== userId) {
      throw new ForbiddenException('You do not own this tour package');
    }

    return this.prisma.tourDeparture.create({
      data: {
        tourPackageId,
        departureDate: new Date(dto.departureDate),
        startTime: dto.startTime,
        totalQuota: dto.totalQuota,
        priceOverride:
          dto.priceOverride !== undefined
            ? new Prisma.Decimal(dto.priceOverride)
            : null,
        status: TourDepartureStatus.OPEN,
      },
    });
  }

  async upsertVehicleAvailability(
    userId: string,
    vehicleId: string,
    dto: UpsertVehicleAvailabilityDto,
  ) {
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { listing: { include: { partner: true } } },
    });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    if (vehicle.listing.partner.userId !== userId) {
      throw new ForbiddenException('You do not own this vehicle');
    }

    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    const endExclusive = new Date(end);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const dates = this.enumerateDates(start, endExclusive);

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
        const updated = await tx.$executeRaw`
          UPDATE room_inventories
          SET booked_rooms = booked_rooms + ${quantity}
          WHERE room_type_id = ${roomTypeId}::uuid
            AND date = ${date}::date
            AND is_closed = false
            AND (total_rooms - booked_rooms) >= ${quantity}
        `;
        if (updated !== 1) {
          throw new ConflictException(
            `Room availability changed concurrently on ${date.toISOString().slice(0, 10)}`,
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
      await tx.$executeRaw`
        UPDATE room_inventories
        SET booked_rooms = GREATEST(0, booked_rooms - ${quantity})
        WHERE room_type_id = ${roomTypeId}::uuid
          AND date = ${date}::date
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
    });
    if (!departure) {
      throw new NotFoundException('Tour departure not found');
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
              WHEN booked_quota + ${quantity} >= total_quota THEN 'FULL'::"TourDepartureStatus"
              ELSE status
            END
        WHERE id = ${tourDepartureId}::uuid
          AND status = 'OPEN'::"TourDepartureStatus"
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
            WHEN status = 'FULL'::"TourDepartureStatus" AND GREATEST(0, booked_quota - ${quantity}) < total_quota
              THEN 'OPEN'::"TourDepartureStatus"
            ELSE status
          END
      WHERE id = ${tourDepartureId}::uuid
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
        const updated = await tx.$executeRaw`
          UPDATE vehicle_availabilities
          SET booked_units = booked_units + ${quantity}
          WHERE vehicle_id = ${vehicleId}::uuid
            AND date = ${date}::date
            AND is_closed = false
            AND (total_units - booked_units) >= ${quantity}
        `;
        if (updated !== 1) {
          throw new ConflictException(
            `Vehicle availability changed concurrently on ${date.toISOString().slice(0, 10)}`,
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
      await tx.$executeRaw`
        UPDATE vehicle_availabilities
        SET booked_units = GREATEST(0, booked_units - ${quantity})
        WHERE vehicle_id = ${vehicleId}::uuid
          AND date = ${date}::date
      `;
    }
  }
}
