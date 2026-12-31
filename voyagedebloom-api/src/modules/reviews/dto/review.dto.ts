import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ReviewStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateReviewDto {
  @ApiProperty({ description: 'Completed booking ID' })
  @IsUUID()
  bookingId!: string;

  @ApiPropertyOptional({
    description: 'Optional listing ID; if provided, must match booking.listingId',
  })
  @IsOptional()
  @IsUUID()
  listingId?: string;

  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({ example: 'Unforgettable stay in Ubud!' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @ApiProperty({
    minLength: 5,
    maxLength: 2000,
    example: 'Clean villa, responsive host, and smooth check-in.',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(2000)
  comment!: string;
}

export class UpdateReviewDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5, example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ example: 'Updated review title' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @ApiPropertyOptional({
    minLength: 5,
    maxLength: 2000,
    example: 'Updated comment after checkout.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(2000)
  comment?: string;
}

export class PartnerReplyDto {
  @ApiProperty({
    minLength: 2,
    maxLength: 1500,
    example: 'Thank you for staying with us! We look forward to welcoming you again.',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(1500)
  reply!: string;
}

export class ModerateReviewDto {
  @ApiProperty({ enum: ReviewStatus })
  @IsEnum(ReviewStatus)
  status!: ReviewStatus;

  @ApiProperty({
    minLength: 3,
    maxLength: 1000,
    example: 'Contains promotional spam / violates community guidelines',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}

export type PublicReviewSort = 'newest' | 'rating_desc' | 'rating_asc';

export class PublicReviewQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({
    enum: ['newest', 'rating_desc', 'rating_asc'],
    default: 'newest',
  })
  @IsOptional()
  @IsEnum(['newest', 'rating_desc', 'rating_asc'])
  sortBy?: PublicReviewSort = 'newest';
}

export class CustomerReviewQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ReviewStatus })
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;
}

export class PartnerReviewQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filter by specific listing ID' })
  @IsOptional()
  @IsUUID()
  listingId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ description: 'Filter by whether partner has replied' })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  hasReply?: boolean;

  @ApiPropertyOptional({
    enum: ['newest', 'rating_desc', 'rating_asc'],
    default: 'newest',
  })
  @IsOptional()
  @IsEnum(['newest', 'rating_desc', 'rating_asc'])
  sortBy?: PublicReviewSort = 'newest';
}

export class AdminReviewQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ReviewStatus })
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  listingId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({
    enum: ['newest', 'rating_desc', 'rating_asc'],
    default: 'newest',
  })
  @IsOptional()
  @IsEnum(['newest', 'rating_desc', 'rating_asc'])
  sortBy?: PublicReviewSort = 'newest';
}
