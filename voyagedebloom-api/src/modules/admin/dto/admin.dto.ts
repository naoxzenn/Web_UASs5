import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PublicationStatus, UserRole, UserStatus } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export class ReviewPartnerApplicationDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  approved!: boolean;

  @ApiPropertyOptional({ example: 'Incomplete legal document' })
  @IsOptional()
  @IsString()
  rejectionReason?: string;
}

export class ModerateListingDto {
  @ApiProperty({
    enum: [
      PublicationStatus.PUBLISHED,
      PublicationStatus.REJECTED,
      PublicationStatus.ARCHIVED,
    ],
  })
  @IsEnum(PublicationStatus)
  status!: PublicationStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  moderationNotes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;
}

export class UpdateUserStatusDto {
  @ApiProperty({ enum: UserStatus })
  @IsEnum(UserStatus)
  status!: UserStatus;

  @ApiPropertyOptional({ enum: UserRole })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;
}

export class SettleCommissionDto {
  @ApiProperty({ example: 'Manual settlement batch #2026-12' })
  @IsString()
  @IsNotEmpty()
  description!: string;
}
