import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentSource, RefundStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto.js';

export class CreateRefundRequestDto {
  @ApiProperty({ description: 'Booking ID to request refund for' })
  @IsUUID()
  bookingId!: string;

  @ApiProperty({
    enum: PaymentSource,
    description: 'PLATFORM (DP via Xendit) or PARTNER (verified direct remaining payment)',
  })
  @IsEnum(PaymentSource)
  paymentSource!: PaymentSource;

  @ApiPropertyOptional({
    example: 300000,
    description:
      'Optional partial refund amount; defaults to maximum refundable amount for the selected paymentSource',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  amount?: number;

  @ApiProperty({ example: 'Customer cancelled within free cancellation window' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class ProcessPlatformRefundDto {
  @ApiPropertyOptional({
    enum: ['XENDIT_API', 'MANUAL'],
    default: 'XENDIT_API',
    description:
      'Use XENDIT_API to call Xendit /refunds or MANUAL when processed via Xendit Dashboard with externalRefundId/proofUrl',
  })
  @IsOptional()
  @IsEnum(['XENDIT_API', 'MANUAL'])
  mode?: 'XENDIT_API' | 'MANUAL';

  @ApiPropertyOptional({
    example: 'rfn-123456',
    description: 'Required when mode is MANUAL (Xendit Dashboard refund ID)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(191)
  externalRefundId?: string;

  @ApiPropertyOptional({
    description: 'Optional proof URL for manual Xendit Dashboard refund',
  })
  @IsOptional()
  @IsUrl()
  proofUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class SubmitPartnerRefundProofDto {
  @ApiProperty({ example: 'https://res.cloudinary.com/.../refund-proof.jpg' })
  @IsUrl()
  proofUrl!: string;

  @ApiPropertyOptional({ example: 'TRF-REFUND-20261230-01' })
  @IsOptional()
  @IsString()
  @MaxLength(191)
  externalRefundId?: string;
}

export class VerifyPartnerRefundDto {
  @ApiPropertyOptional({ example: 'Transfer proof verified against customer claim' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class RejectRefundDto {
  @ApiProperty({ example: 'Cancellation request is outside eligible policy window' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class RefundListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RefundStatus })
  @IsOptional()
  @IsEnum(RefundStatus)
  status?: RefundStatus;

  @ApiPropertyOptional({ enum: PaymentSource })
  @IsOptional()
  @IsEnum(PaymentSource)
  paymentSource?: PaymentSource;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  bookingId?: string;
}

export interface XenditRefundWebhookPayload {
  event?: string;
  data?: {
    refund_id?: string;
    id?: string;
    reference_id?: string;
    status?: string;
    amount?: number;
    currency?: string;
    failure_code?: string;
  };
}
