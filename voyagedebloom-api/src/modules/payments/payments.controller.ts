import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import {
  CreateDpPaymentDto,
  type XenditInvoiceWebhookPayload,
} from './dto/payment.dto.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments (Xendit DP)')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @ApiBearerAuth()
  @Post('dp')
  @ApiOperation({ summary: 'Create Xendit DP payment invoice for a booking' })
  createDpPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDpPaymentDto,
  ) {
    return this.paymentsService.createDpPaymentRequest(user.id, dto.bookingId);
  }

  @ApiBearerAuth()
  @Get(':id')
  @ApiOperation({ summary: 'Retrieve DP payment status' })
  getStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.paymentsService.getPaymentStatus(user.id, id);
  }

  @Public()
  @Post('webhooks/xendit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Handle Xendit invoice webhook with signature verification' })
  handleXenditWebhook(
    @Headers('x-callback-token') callbackToken: string | undefined,
    @Body() payload: XenditInvoiceWebhookPayload,
  ) {
    return this.paymentsService.handleXenditWebhook(callbackToken, payload);
  }
}
