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
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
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
  @Roles(UserRole.CUSTOMER)
  @Post('dp')
  @ApiOperation({ summary: 'Create Xendit DP payment invoice for a booking' })
  createDpPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDpPaymentDto,
  ) {
    return this.paymentsService.createDpPaymentRequest(user.id, dto.bookingId);
  }

  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER)
  @Get('booking/:bookingId')
  @ApiOperation({ summary: 'Get DP payment history for a customer booking' })
  getBookingPayments(
    @CurrentUser() user: AuthenticatedUser,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ) {
    return this.paymentsService.getPaymentsForBooking(user.id, bookingId);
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

  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER, UserRole.ADMIN)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post(':id/sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reconcile/sync DP payment status directly from Xendit Invoice API',
  })
  syncStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.paymentsService.syncPaymentStatus(user.id, user.role, id);
  }

  @Public()
  @Post('webhooks/xendit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Handle Xendit invoice webhook with callback token verification',
  })
  handleXenditWebhook(
    @Headers('x-callback-token') callbackToken: string | undefined,
    @Body() payload: XenditInvoiceWebhookPayload,
  ) {
    return this.paymentsService.handleXenditWebhook(callbackToken, payload);
  }
}
