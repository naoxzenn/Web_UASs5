import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { RefundListQueryDto } from '../refunds/dto/refund.dto.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { AdminService } from './admin.service.js';
import {
  AdminBookingsQueryDto,
  AdminCancellationPoliciesQueryDto,
  AdminCommissionsQueryDto,
  AdminLedgerQueryDto,
  AdminListingsQueryDto,
  CreateCancellationPolicyDto,
  ModerateListingDto,
  ReactivatePartnerDto,
  ReviewPartnerApplicationDto,
  SuspendPartnerDto,
  SettleCommissionDto,
  UpdateCancellationPolicyDto,
  UpdateCancellationPolicyStatusDto,
  UpdateUserStatusDto,
} from './dto/admin.dto.js';

@ApiTags('Admin Operations')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly bookingsService: BookingsService,
    private readonly refundsService: RefundsService,
  ) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Get platform operational dashboard statistics' })
  getDashboard() {
    return this.adminService.getDashboardStats();
  }

  @Get('users')
  @ApiOperation({ summary: 'List all platform users' })
  listUsers(@Query() query: PaginationQueryDto) {
    return this.adminService.listUsers(query);
  }

  @Patch('users/:id/status')
  @ApiOperation({ summary: 'Update user status or role' })
  updateUserStatus(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.adminService.updateUserStatus(admin.id, id, dto);
  }

  @Get('partner-applications')
  @ApiOperation({ summary: 'List partner registration applications' })
  listPartnerApplications(@Query() query: PaginationQueryDto) {
    return this.adminService.listPartnerApplications(query);
  }

  @Get('partner-applications/:id')
  @ApiOperation({ summary: 'Get partner registration application detail' })
  getPartnerApplicationDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getPartnerApplicationDetail(id);
  }

  @Post('partner-applications/:id/review')
  @ApiOperation({ summary: 'Approve or reject a partner application' })
  reviewPartnerApplication(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewPartnerApplicationDto,
  ) {
    return this.adminService.reviewPartnerApplication(admin.id, id, dto);
  }

  @Patch('partners/:partnerId/suspend')
  @ApiOperation({ summary: 'Suspend an active partner with mandatory reason' })
  suspendPartner(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('partnerId', ParseUUIDPipe) partnerId: string,
    @Body() dto: SuspendPartnerDto,
  ) {
    return this.adminService.suspendPartner(admin.id, partnerId, dto);
  }

  @Patch('partners/:partnerId/reactivate')
  @ApiOperation({ summary: 'Reactivate a suspended partner' })
  reactivatePartner(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('partnerId', ParseUUIDPipe) partnerId: string,
    @Body() dto: ReactivatePartnerDto,
  ) {
    return this.adminService.reactivatePartner(admin.id, partnerId, dto);
  }

  @Get('listings')
  @ApiOperation({ summary: 'List all listings across partners with filters' })
  listListings(@Query() query: AdminListingsQueryDto) {
    return this.adminService.listListings(query);
  }

  @Get('listings/:id')
  @ApiOperation({ summary: 'Get full listing detail for admin moderation' })
  getListingDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getListingDetail(id);
  }

  @Patch('listings/:id/moderate')
  @ApiOperation({ summary: 'Moderate a listing publication status' })
  moderateListing(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateListingDto,
  ) {
    return this.adminService.moderateListing(admin.id, id, dto);
  }

  @Get('bookings')
  @ApiOperation({ summary: 'Monitor all bookings with filters' })
  listBookings(@Query() query: AdminBookingsQueryDto) {
    return this.adminService.listBookings(query);
  }

  @Get('bookings/:id')
  @ApiOperation({ summary: 'Get booking detail for admin monitoring' })
  getBookingDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getBookingDetail(id);
  }

  @Post('bookings/expire-overdue')
  @ApiOperation({ summary: 'Manually expire overdue bookings and release inventory' })
  expireOverdueBookings() {
    return this.bookingsService.expireOverdueBookings();
  }

  @Get('payments')
  @ApiOperation({ summary: 'Monitor all DP gateway payments' })
  listPayments(@Query() query: PaginationQueryDto) {
    return this.adminService.listPayments(query);
  }

  @Get('commissions')
  @ApiOperation({ summary: 'Monitor partner commissions with filters' })
  listCommissions(@Query() query: AdminCommissionsQueryDto) {
    return this.adminService.listCommissions(query);
  }

  @Post('commissions/:id/settle')
  @ApiOperation({ summary: 'Record manual settlement of a due commission' })
  settleCommission(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SettleCommissionDto,
  ) {
    return this.adminService.settleCommission(admin.id, id, dto.description);
  }

  @Get('partner-ledger')
  @ApiOperation({ summary: 'Inspect partner ledger entries with filters' })
  listPartnerLedger(@Query() query: AdminLedgerQueryDto) {
    return this.adminService.listPartnerLedger(query);
  }

  @Get('partner-payment-confirmations')
  @ApiOperation({ summary: 'Inspect partner remaining payment confirmations' })
  listPartnerPaymentConfirmations(@Query() query: PaginationQueryDto) {
    return this.adminService.listPartnerPaymentConfirmations(query);
  }

  @Get('refunds')
  @ApiOperation({ summary: 'Inspect refund records with filters' })
  listRefunds(@Query() query: RefundListQueryDto) {
    return this.refundsService.listAdminRefunds(query);
  }

  @Get('settlements')
  @ApiOperation({ summary: 'Inspect recorded commission settlements' })
  listSettlements(@Query() query: PaginationQueryDto) {
    return this.adminService.listSettlements(query);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Inspect system audit logs' })
  listAuditLogs(@Query() query: PaginationQueryDto) {
    return this.adminService.listAuditLogs(query);
  }

  @Post('cancellation-policies')
  @ApiOperation({ summary: 'Create a master cancellation policy (ADMIN)' })
  createCancellationPolicy(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: CreateCancellationPolicyDto,
  ) {
    return this.adminService.createCancellationPolicy(admin.id, dto);
  }

  @Get('cancellation-policies')
  @ApiOperation({ summary: 'List all cancellation policies with search & filter' })
  listCancellationPolicies(@Query() query: AdminCancellationPoliciesQueryDto) {
    return this.adminService.listCancellationPolicies(query);
  }

  @Get('cancellation-policies/:id')
  @ApiOperation({ summary: 'Get cancellation policy detail' })
  getCancellationPolicyDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.getCancellationPolicyDetail(id);
  }

  @Patch('cancellation-policies/:id')
  @ApiOperation({ summary: 'Update a master cancellation policy (ADMIN)' })
  updateCancellationPolicy(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCancellationPolicyDto,
  ) {
    return this.adminService.updateCancellationPolicy(admin.id, id, dto);
  }

  @Patch('cancellation-policies/:id/status')
  @ApiOperation({ summary: 'Activate or deactivate a cancellation policy (ADMIN)' })
  updateCancellationPolicyStatus(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCancellationPolicyStatusDto,
  ) {
    return this.adminService.updateCancellationPolicyStatus(
      admin.id,
      id,
      dto.isActive,
    );
  }
}
