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
import { AdminService } from './admin.service.js';
import {
  AdminListingsQueryDto,
  ModerateListingDto,
  ReviewPartnerApplicationDto,
  SettleCommissionDto,
  UpdateUserStatusDto,
} from './dto/admin.dto.js';

@ApiTags('Admin Operations')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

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
  @ApiOperation({ summary: 'Monitor all bookings' })
  listBookings(@Query() query: PaginationQueryDto) {
    return this.adminService.listBookings(query);
  }

  @Get('payments')
  @ApiOperation({ summary: 'Monitor all DP gateway payments' })
  listPayments(@Query() query: PaginationQueryDto) {
    return this.adminService.listPayments(query);
  }

  @Get('commissions')
  @ApiOperation({ summary: 'Monitor partner commissions' })
  listCommissions(@Query() query: PaginationQueryDto) {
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
  @ApiOperation({ summary: 'Inspect partner ledger entries' })
  listPartnerLedger(@Query() query: PaginationQueryDto) {
    return this.adminService.listPartnerLedger(query);
  }

  @Get('partner-payment-confirmations')
  @ApiOperation({ summary: 'Inspect partner remaining payment confirmations' })
  listPartnerPaymentConfirmations(@Query() query: PaginationQueryDto) {
    return this.adminService.listPartnerPaymentConfirmations(query);
  }

  @Get('refunds')
  @ApiOperation({ summary: 'Inspect refund records' })
  listRefunds(@Query() query: PaginationQueryDto) {
    return this.adminService.listRefunds(query);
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
}
