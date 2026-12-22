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
import {
  CreateListingDto,
  CreateRoomTypeDto,
  UpdateListingDto,
} from './dto/listing.dto.js';
import { ListingsService } from './listings.service.js';

@ApiTags('Partner Listings')
@ApiBearerAuth()
@Roles(UserRole.PARTNER, UserRole.ADMIN)
@Controller('partners/me/listings')
export class ListingsController {
  constructor(private readonly listingsService: ListingsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new listing (STAY, EXPLORE, or MOVE)' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateListingDto,
  ) {
    return this.listingsService.createListing(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List partner own listings' })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.listingsService.listPartnerListings(user.id, query);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a partner listing' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateListingDto,
  ) {
    return this.listingsService.updateListing(user.id, id, dto);
  }

  @Post(':id/submit')
  @ApiOperation({ summary: 'Submit listing for admin moderation review' })
  submit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.listingsService.submitForReview(user.id, id);
  }

  @Post(':id/room-types')
  @ApiOperation({ summary: 'Add a room type to a STAY listing' })
  addRoomType(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateRoomTypeDto,
  ) {
    return this.listingsService.addRoomType(user.id, id, dto);
  }
}
