import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
  AdminReviewQueryDto,
  CreateReviewDto,
  CustomerReviewQueryDto,
  ModerateReviewDto,
  PartnerReplyDto,
  PartnerReviewQueryDto,
  PublicReviewQueryDto,
  UpdateReviewDto,
} from './dto/review.dto.js';
import { ReviewsService } from './reviews.service.js';

@ApiTags('Reviews & Ratings')
@Controller()
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  // --- CUSTOMER ---
  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('reviews')
  @ApiOperation({ summary: 'Submit a review for a COMPLETED booking' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviewsService.createReview(user.id, dto);
  }

  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER)
  @Get('reviews/me')
  @ApiOperation({ summary: 'List reviews submitted by the current customer' })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: CustomerReviewQueryDto,
  ) {
    return this.reviewsService.listCustomerReviews(user.id, query);
  }

  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER)
  @Get('reviews/:id')
  @ApiOperation({ summary: 'Get detail of a review owned by the current customer' })
  getMyDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reviewsService.getCustomerReviewDetail(user.id, id);
  }

  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER)
  @Patch('reviews/:id')
  @ApiOperation({ summary: 'Update own review' })
  updateMine(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviewsService.updateCustomerReview(user.id, id, dto);
  }

  @ApiBearerAuth()
  @Roles(UserRole.CUSTOMER)
  @Delete('reviews/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete own review' })
  deleteMine(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reviewsService.deleteCustomerReview(user.id, id);
  }

  // --- PARTNER ---
  @ApiBearerAuth()
  @Roles(UserRole.PARTNER)
  @Get('partners/me/reviews')
  @ApiOperation({ summary: 'List reviews for listings owned by current partner' })
  listPartnerReviews(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PartnerReviewQueryDto,
  ) {
    return this.reviewsService.listPartnerReviews(user.id, query);
  }

  @ApiBearerAuth()
  @Roles(UserRole.PARTNER)
  @Get('partners/me/reviews/:id')
  @ApiOperation({ summary: 'Get review detail for current partner listing' })
  getPartnerReviewDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reviewsService.getPartnerReviewDetail(user.id, id);
  }

  @ApiBearerAuth()
  @Roles(UserRole.PARTNER)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('partners/me/reviews/:id/reply')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reply to a customer review on own listing' })
  createPartnerReply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PartnerReplyDto,
  ) {
    return this.reviewsService.createPartnerReply(user.id, id, dto);
  }

  @ApiBearerAuth()
  @Roles(UserRole.PARTNER)
  @Patch('partners/me/reviews/:id/reply')
  @ApiOperation({ summary: 'Update own reply on a customer review' })
  updatePartnerReply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PartnerReplyDto,
  ) {
    return this.reviewsService.updatePartnerReply(user.id, id, dto);
  }

  // --- ADMIN ---
  @ApiBearerAuth()
  @Roles(UserRole.ADMIN)
  @Get('admin/reviews')
  @ApiOperation({ summary: 'List all reviews across platform (ADMIN)' })
  listAdminReviews(@Query() query: AdminReviewQueryDto) {
    return this.reviewsService.listAdminReviews(query);
  }

  @ApiBearerAuth()
  @Roles(UserRole.ADMIN)
  @Get('admin/reviews/:id')
  @ApiOperation({ summary: 'Get full review detail (ADMIN)' })
  getAdminReviewDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.reviewsService.getAdminReviewDetail(id);
  }

  @ApiBearerAuth()
  @Roles(UserRole.ADMIN)
  @Patch('admin/reviews/:id/moderate')
  @ApiOperation({ summary: 'Moderate review visibility with mandatory reason (ADMIN)' })
  moderate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateReviewDto,
  ) {
    return this.reviewsService.moderateReview(user.id, id, dto);
  }

  // --- PUBLIC DISCOVERY ---
  @Public()
  @Get('discovery/listings/:listingId/reviews')
  @ApiOperation({ summary: 'List published reviews for a listing' })
  listForListing(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Query() query: PublicReviewQueryDto,
  ) {
    return this.reviewsService.listListingReviews(listingId, query);
  }

  @Public()
  @Get('discovery/listings/:listingId/reviews/summary')
  @ApiOperation({ summary: 'Get rating summary and 1-5 distribution for a listing' })
  getListingSummary(@Param('listingId', ParseUUIDPipe) listingId: string) {
    return this.reviewsService.getListingRatingSummary(listingId);
  }
}
