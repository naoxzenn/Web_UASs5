import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class CreateDpPaymentDto {
  @ApiProperty({ description: 'Booking ID to pay Down Payment (DP) for' })
  @IsUUID()
  bookingId!: string;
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
}
