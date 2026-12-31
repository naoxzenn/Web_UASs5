import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ConfirmationType,
  DpType,
  ListingCategory,
  PublicationStatus,
  TransmissionType,
  VehicleType,
} from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class LocationDto {
  @ApiPropertyOptional({ default: 'Indonesia' })
  @IsOptional()
  @IsString()
  country?: string;

  @ApiProperty({ example: 'Bali' })
  @IsString()
  @IsNotEmpty()
  province!: string;

  @ApiProperty({ example: 'Ubud' })
  @IsString()
  @IsNotEmpty()
  city!: string;

  @ApiPropertyOptional({ example: 'Gianyar' })
  @IsOptional()
  @IsString()
  district?: string;

  @ApiProperty({ example: 'Jl. Raya Ubud No. 88' })
  @IsString()
  @IsNotEmpty()
  address!: string;

  @ApiPropertyOptional({ example: '80571' })
  @IsOptional()
  @IsString()
  postalCode?: string;

  @ApiPropertyOptional({ example: -8.5069 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  latitude?: number;

  @ApiPropertyOptional({ example: 115.2625 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  longitude?: number;
}

export class UpdateLocationDto extends PartialType(LocationDto) {}

export class ListingImageInputDto {
  @ApiProperty()
  @IsUrl()
  url!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  publicId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  altText?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class HotelPropertyInputDto {
  @ApiPropertyOptional({ example: 'VILLA', default: 'HOTEL' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  accommodationType?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  starRating?: number;

  @ApiPropertyOptional({ default: '14:00' })
  @IsOptional()
  @IsString()
  checkInTime?: string;

  @ApiPropertyOptional({ default: '12:00' })
  @IsOptional()
  @IsString()
  checkOutTime?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  amenities?: string[];
}

export class TourPackageInputDto {
  @ApiPropertyOptional({ example: 'DAY_TOUR' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  tourType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  durationHours?: number;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  durationDays?: number;

  @ApiProperty({ example: 'Sanur Harbour Gate 2' })
  @IsString()
  @IsNotEmpty()
  meetingPoint!: string;

  @ApiProperty({ example: [{ day: 1, title: 'Snorkeling & Cliff View' }] })
  @IsNotEmpty()
  itinerary!: unknown;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  inclusions?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  exclusions?: string[];

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  minParticipants?: number;

  @ApiProperty({ default: 15 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxParticipants!: number;
}

export class VehicleInputDto {
  @ApiProperty({ enum: VehicleType })
  @IsEnum(VehicleType)
  vehicleType!: VehicleType;

  @ApiProperty({ example: 'Toyota' })
  @IsString()
  @IsNotEmpty()
  brand!: string;

  @ApiProperty({ example: 'Innova Zenix' })
  @IsString()
  @IsNotEmpty()
  model!: string;

  @ApiPropertyOptional({ example: 2025 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1990)
  year?: number;

  @ApiPropertyOptional({ enum: TransmissionType, default: TransmissionType.AUTOMATIC })
  @IsOptional()
  @IsEnum(TransmissionType)
  transmission?: TransmissionType;

  @ApiProperty({ example: 7 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  seatCapacity!: number;

  @ApiPropertyOptional({ default: 2 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  luggageCapacity?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  withDriver?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  requirements?: string[];

  @ApiPropertyOptional({ type: [String], example: ['AC', 'USB Charger', 'Bluetooth'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  features?: string[];

  @ApiProperty({ example: 650000 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  dailyRate!: number;
}

export class CreateListingDto {
  @ApiProperty({ enum: ListingCategory })
  @IsEnum(ListingCategory)
  category!: ListingCategory;

  @ApiProperty({ example: 'The Bloom Villa Ubud' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  shortDescription?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  description!: string;

  @ApiProperty({ example: 1000000 })
  @Type(() => Number)
  @IsNumber()
  @Min(1000)
  basePrice!: number;

  @ApiProperty({ enum: DpType, default: DpType.PERCENTAGE })
  @IsEnum(DpType)
  dpType!: DpType;

  @ApiProperty({
    example: 30,
    description: 'Percentage (10-100) or fixed IDR amount (>= 10% of basePrice)',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(10)
  dpValue!: number;

  @ApiProperty({ enum: ConfirmationType, default: ConfirmationType.REQUEST })
  @IsEnum(ConfirmationType)
  confirmationType!: ConfirmationType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  cancellationPolicyId?: string;

  @ApiProperty({ type: LocationDto })
  @ValidateNested()
  @Type(() => LocationDto)
  location!: LocationDto;

  @ApiPropertyOptional({ type: [ListingImageInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ListingImageInputDto)
  images?: ListingImageInputDto[];

  @ApiPropertyOptional({ type: HotelPropertyInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => HotelPropertyInputDto)
  hotel?: HotelPropertyInputDto;

  @ApiPropertyOptional({ type: TourPackageInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TourPackageInputDto)
  tour?: TourPackageInputDto;

  @ApiPropertyOptional({ type: VehicleInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleInputDto)
  vehicle?: VehicleInputDto;
}

export class UpdateListingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  shortDescription?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1000)
  basePrice?: number;

  @ApiPropertyOptional({ enum: DpType })
  @IsOptional()
  @IsEnum(DpType)
  dpType?: DpType;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(10)
  dpValue?: number;

  @ApiPropertyOptional({ enum: ConfirmationType })
  @IsOptional()
  @IsEnum(ConfirmationType)
  confirmationType?: ConfirmationType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  cancellationPolicyId?: string;

  @ApiPropertyOptional({ type: UpdateLocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateLocationDto)
  location?: UpdateLocationDto;

  @ApiPropertyOptional({ type: [ListingImageInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ListingImageInputDto)
  images?: ListingImageInputDto[];

  @ApiPropertyOptional({ type: HotelPropertyInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => HotelPropertyInputDto)
  hotel?: Partial<HotelPropertyInputDto>;

  @ApiPropertyOptional({ type: TourPackageInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TourPackageInputDto)
  tour?: Partial<TourPackageInputDto>;

  @ApiPropertyOptional({ type: VehicleInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleInputDto)
  vehicle?: Partial<VehicleInputDto>;
}

export class PartnerListingsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ListingCategory })
  @IsOptional()
  @IsEnum(ListingCategory)
  category?: ListingCategory;

  @ApiPropertyOptional({ enum: PublicationStatus })
  @IsOptional()
  @IsEnum(PublicationStatus)
  publicationStatus?: PublicationStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  q?: string;
}

export class CreateRoomTypeDto {
  @ApiProperty({ example: 'Deluxe Garden Suite' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ example: 2 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxGuests!: number;

  @ApiPropertyOptional({ example: 'King' })
  @IsOptional()
  @IsString()
  bedType?: string;

  @ApiPropertyOptional({ example: 42 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  sizeSqm?: number;

  @ApiProperty({ example: 1200000 })
  @Type(() => Number)
  @IsNumber()
  @Min(1000)
  basePrice!: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  amenities?: string[];
}

export class UpdateRoomTypeDto extends PartialType(CreateRoomTypeDto) {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class AddListingImageDto {
  @ApiProperty({
    example: 'voyage-de-bloom/listings/<partnerId>/<listingId>/photo-1',
    description: 'Cloudinary publicId uploaded via signed upload',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  publicId!: string;

  @ApiPropertyOptional({
    description: 'Optional Cloudinary secure_url to cross-check',
  })
  @IsOptional()
  @IsUrl()
  url?: string;

  @ApiPropertyOptional({ example: 'Poolside villa view' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  altText?: string;

  @ApiPropertyOptional({ example: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class UpdateListingImageDto {
  @ApiPropertyOptional({ example: 'Updated image caption' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  altText?: string;

  @ApiPropertyOptional({ example: 1, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}
