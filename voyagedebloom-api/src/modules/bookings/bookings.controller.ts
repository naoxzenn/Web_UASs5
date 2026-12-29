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
import { BookingStatus, UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { BookingsService } from './bookings.service.js';
import {
  BookingActionReasonDto,
  BookingListQueryDto,
  CreateBookingDto,
} from './dto/booking.dto.js';

@ApiTags('Bookings')
@ApiBearerAuth()
@Controller()
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Roles(UserRole.CUSTOMER)
  @Post('bookings')
  @ApiOperation({ summary: 'Create a single-listing booking (INSTANT or REQUEST)' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateBookingDto,
  ) {
    return this.bookingsService.createBooking(user.id, dto);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('bookings/me')
  @ApiOperation({ summary: 'List current customer bookings with filters' })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: BookingListQueryDto,
  ) {
    return this.bookingsService.listCustomerBookings(user.id, query);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('bookings/:id')
  @ApiOperation({ summary: 'Get booking detail for customer' })
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.getBookingDetailForCustomer(user.id, id);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('bookings/:id/payment-summary')
  @ApiOperation({ summary: 'Get booking financial & DP/remaining payment summary' })
  paymentSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.getCustomerPaymentSummary(user.id, id);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('bookings/:id/payment-history')
  @ApiOperation({ summary: 'Get booking DP & partner payment confirmation history' })
  paymentHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.getCustomerPaymentHistory(user.id, id);
  }

  @Roles(UserRole.CUSTOMER)
  @Get('bookings/:id/remaining-balance')
  @ApiOperation({ summary: 'Get remaining balance payable directly to partner' })
  remainingBalance(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.getCustomerRemainingBalance(user.id, id);
  }

  @Roles(UserRole.CUSTOMER)
  @Post('bookings/:id/cancel')
  @ApiOperation({ summary: 'Cancel booking as customer' })
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BookingActionReasonDto,
  ) {
    return this.bookingsService.cancelBookingByCustomer(
      user.id,
      id,
      dto.reason,
    );
  }

  // Partner booking management
  @Roles(UserRole.PARTNER)
  @Get('partners/me/bookings')
  @ApiOperation({ summary: 'List bookings for current partner with filters' })
  listPartnerBookings(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: BookingListQueryDto,
  ) {
    return this.bookingsService.listPartnerBookings(user.id, query);
  }

  @Roles(UserRole.PARTNER)
  @Get('partners/me/bookings/:id')
  @ApiOperation({ summary: 'Get booking detail for current partner' })
  partnerBookingDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.getPartnerBookingDetail(user.id, id);
  }

  @Roles(UserRole.PARTNER)
  @Get('partners/me/bookings/:id/payment-summary')
  @ApiOperation({ summary: 'Get booking payment summary for partner' })
  partnerPaymentSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.getPartnerPaymentSummary(user.id, id);
  }

  @Roles(UserRole.PARTNER)
  @Post('partners/me/bookings/:id/accept')
  @ApiOperation({ summary: 'Accept a REQUEST booking and lock inventory' })
  acceptBooking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.acceptBookingRequest(user.id, id);
  }

  @Roles(UserRole.PARTNER)
  @Post('partners/me/bookings/:id/reject')
  @ApiOperation({ summary: 'Reject a REQUEST booking' })
  rejectBooking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BookingActionReasonDto,
  ) {
    return this.bookingsService.rejectBookingRequest(user.id, id, dto.reason);
  }

  @Roles(UserRole.PARTNER)
  @Post('partners/me/bookings/:id/start')
  @ApiOperation({ summary: 'Mark confirmed booking as IN_PROGRESS' })
  startBooking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.transitionPartnerBookingStatus(
      user.id,
      id,
      BookingStatus.IN_PROGRESS,
    );
  }

  @Roles(UserRole.PARTNER)
  @Post('partners/me/bookings/:id/complete')
  @ApiOperation({ summary: 'Mark booking as COMPLETED' })
  completeBooking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookingsService.transitionPartnerBookingStatus(
      user.id,
      id,
      BookingStatus.COMPLETED,
    );
  }
}
