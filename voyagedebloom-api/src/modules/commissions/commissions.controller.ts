import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { CommissionsService } from './commissions.service.js';
import {
  ReportRemainingPaymentDto,
  VerifyRemainingPaymentDto,
} from './dto/commission.dto.js';

@ApiTags('Partner Finance & Commissions')
@ApiBearerAuth()
@Roles(UserRole.PARTNER, UserRole.ADMIN)
@Controller('partners/me')
export class CommissionsController {
  constructor(private readonly commissionsService: CommissionsService) {}

  @Post('bookings/:id/remaining-payment/report')
  @ApiOperation({ summary: 'Report receipt of remaining payment from customer' })
  reportRemainingPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) bookingId: string,
    @Body() dto: ReportRemainingPaymentDto,
  ) {
    return this.commissionsService.reportRemainingPayment(
      user.id,
      bookingId,
      dto,
    );
  }

  @Post('bookings/:id/remaining-payment/verify')
  @ApiOperation({ summary: 'Verify reported remaining payment receipt' })
  verifyRemainingPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) bookingId: string,
    @Body() dto: VerifyRemainingPaymentDto,
  ) {
    return this.commissionsService.verifyRemainingPayment(
      user.id,
      bookingId,
      dto.confirmationId,
    );
  }

  @Get('finance')
  @ApiOperation({ summary: 'Get partner financial summary and ledger balance' })
  getFinanceSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.commissionsService.getPartnerFinanceSummary(user.id);
  }

  @Get('commissions')
  @ApiOperation({ summary: 'List partner commission obligations' })
  listCommissions(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.commissionsService.listPartnerCommissions(user.id, query);
  }

  @Get('ledger')
  @ApiOperation({ summary: 'List partner double-entry ledger entries' })
  listLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.commissionsService.listPartnerLedger(user.id, query);
  }
}
