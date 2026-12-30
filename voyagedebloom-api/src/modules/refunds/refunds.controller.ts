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
  Query,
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
  CreateRefundRequestDto,
  ProcessPlatformRefundDto,
  RefundListQueryDto,
  RejectRefundDto,
  SubmitPartnerRefundProofDto,
  VerifyPartnerRefundDto,
  type XenditRefundWebhookPayload,
} from './dto/refund.dto.js';
import { RefundsService } from './refunds.service.js';

@ApiTags('Refunds')
@ApiBearerAuth()
@Controller()
export class RefundsController {
  constructor(private readonly refundsService: RefundsService) {}

  // --- CUSTOMER ---
  @Roles(UserRole.CUSTOMER)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('refunds')
  @ApiOperation({ summary: 'Submit a customer refund request for a booking' })
  createRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateRefundRequestDto,
  ) {
    return this.refundsService.createCustomerRefundRequest(user.id, dto);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('refunds/me')
  @ApiOperation({ summary: 'List refund requests for current customer' })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: RefundListQueryDto,
  ) {
    return this.refundsService.listCustomerRefunds(user.id, query);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('refunds/:id')
  @ApiOperation({ summary: 'Get refund detail for current customer' })
  getMyDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.refundsService.getCustomerRefundDetail(user.id, id);
  }

  // --- PARTNER ---
  @Roles(UserRole.PARTNER)
  @Get('partners/me/refunds')
  @ApiOperation({ summary: 'List refunds associated with current partner bookings' })
  listPartnerRefunds(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: RefundListQueryDto,
  ) {
    return this.refundsService.listPartnerRefunds(user.id, query);
  }

  @Roles(UserRole.PARTNER)
  @Post('partners/me/refunds/:id/submit-proof')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit transfer proof for a PARTNER refund' })
  submitPartnerProof(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SubmitPartnerRefundProofDto,
  ) {
    return this.refundsService.submitPartnerRefundProof(user.id, id, dto);
  }

  // --- ADMIN ---
  @Roles(UserRole.ADMIN)
  @Post('admin/refunds/:id/process')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Process a PLATFORM DP refund via Xendit API or verified MANUAL mode',
  })
  processPlatformRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProcessPlatformRefundDto,
  ) {
    return this.refundsService.processPlatformRefund(admin.id, id, dto);
  }

  @Roles(UserRole.ADMIN)
  @Post('admin/refunds/:id/verify-partner-refund')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify partner refund proof and finalize PARTNER refund' })
  verifyPartnerRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyPartnerRefundDto,
  ) {
    return this.refundsService.verifyPartnerRefund(admin.id, id, dto.notes);
  }

  @Roles(UserRole.ADMIN)
  @Post('admin/refunds/:id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a pending refund request' })
  rejectRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectRefundDto,
  ) {
    return this.refundsService.rejectRefund(admin.id, id, dto.reason);
  }

  @Roles(UserRole.ADMIN)
  @Post('admin/refunds/:id/reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reconcile a pending PLATFORM refund with Xendit Refunds API',
  })
  reconcilePlatformRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.refundsService.reconcilePlatformRefund(admin.id, id);
  }

  @Roles(UserRole.ADMIN)
  @Post('admin/refunds/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Safely retry a FAILED PLATFORM refund with pre-check lookup',
  })
  retryFailedRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.refundsService.retryFailedPlatformRefund(admin.id, id);
  }

  @Public()
  @Post('payments/webhooks/xendit/refund')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Handle Xendit refund webhook (refund.succeeded / refund.failed)',
  })
  handleXenditRefundWebhook(
    @Headers('x-callback-token') callbackToken: string | undefined,
    @Body() payload: XenditRefundWebhookPayload,
  ) {
    return this.refundsService.handleXenditRefundWebhook(callbackToken, payload);
  }
}
