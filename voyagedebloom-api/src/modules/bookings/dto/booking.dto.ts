import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BookingStatus, ListingCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateBookingDto {
  @ApiProperty({ description: 'Single listing ID per booking' })
  @IsUUID()
  listingId!: string;

  @ApiPropertyOptional({ description: 'Required for STAY category' })
  @IsOptional()
  @IsUUID()
  roomTypeId?: string;

  @ApiPropertyOptional({ description: 'Required for EXPLORE category' })
  @IsOptional()
  @IsUUID()
  tourDepartureId?: string;

  @ApiPropertyOptional({ description: 'Required for MOVE category' })
  @IsOptional()
  @IsUUID()
  vehicleId?: string;

  @ApiPropertyOptional({ example: '2026-12-28' })
  @IsOptional()
  @IsDateString()
  checkInDate?: string;

  @ApiPropertyOptional({ example: '2026-12-30' })
  @IsOptional()
  @IsDateString()
  checkOutDate?: string;

  @ApiProperty({ example: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity: number = 1;

  @ApiPropertyOptional({ example: { leadGuest: 'Ayu Lestari', guestsCount: 2 } })
  @IsOptional()
  @IsObject()
  guestDetails?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'Early check-in if possible' })
  @IsOptional()
  @IsString()
  specialRequests?: string;
}

export class BookingActionReasonDto {
  @ApiPropertyOptional({ example: 'Schedule conflict' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  reason?: string;
}

export class BookingListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: BookingStatus })
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  @ApiPropertyOptional({ enum: ListingCategory })
  @IsOptional()
  @IsEnum(ListingCategory)
  category?: ListingCategory;

  @ApiPropertyOptional({
    enum: ['newest', 'oldest', 'check_in_asc'],
    default: 'newest',
  })
  @IsOptional()
  @IsEnum(['newest', 'oldest', 'check_in_asc'])
  sortBy?: 'newest' | 'oldest' | 'check_in_asc';
}
