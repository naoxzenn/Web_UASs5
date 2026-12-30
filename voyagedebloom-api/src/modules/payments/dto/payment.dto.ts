import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { GatewayPaymentStatus } from '@prisma/client';
import { IsUUID } from 'class-validator';

export class CreateDpPaymentDto {
  @ApiProperty({ description: 'Booking ID to pay Down Payment (DP) for' })
  @IsUUID()
  bookingId!: string;
}

export class PaymentResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  bookingId!: string;

  @ApiProperty()
  referenceId!: string;

  @ApiPropertyOptional({ nullable: true })
  xenditInvoiceId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  xenditPaymentUrl!: string | null;

  @ApiProperty()
  provider!: string;

  @ApiPropertyOptional({ nullable: true })
  paymentMethod!: string | null;

  @ApiProperty()
  amount!: string;

  @ApiProperty()
  currency!: string;

  @ApiProperty()
  status!: GatewayPaymentStatus;

  @ApiPropertyOptional({ nullable: true })
  expiresAt!: Date | null;

  @ApiPropertyOptional({ nullable: true })
  paidAt!: Date | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

export interface XenditInvoiceWebhookPayload {
  id: string;
  external_id: string;
  user_id?: string;
  status: string;
  amount: number;
  paid_amount?: number;
  paid_at?: string;
  payment_method?: string;
  payment_channel?: string;
  currency?: string;
  invoice_url?: string;
  expiry_date?: string;
}
