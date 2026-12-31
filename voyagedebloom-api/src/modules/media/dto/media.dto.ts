import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export enum UploadSignatureContext {
  LISTING = 'LISTING',
  PARTNER = 'PARTNER',
  USER = 'USER',
}

export class GenerateUploadSignatureDto {
  @ApiProperty({
    enum: UploadSignatureContext,
    description: 'Upload context to derive isolated Cloudinary folder',
  })
  @IsEnum(UploadSignatureContext)
  context!: UploadSignatureContext;

  @ApiPropertyOptional({
    description: 'Required when context is LISTING',
  })
  @IsOptional()
  @IsUUID()
  listingId?: string;
}

export class DeleteMediaAssetDto {
  @ApiProperty({
    example: 'voyage-de-bloom/listings/<partnerId>/<listingId>/sample',
    description: 'Cloudinary publicId inside an allowed Voyage de Bloom folder',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  publicId!: string;
}

export class MediaAssetQueryDto {
  @ApiProperty({
    example: 'voyage-de-bloom/listings/<partnerId>/<listingId>/sample',
    description: 'Cloudinary publicId inside an allowed Voyage de Bloom folder',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  publicId!: string;
}
