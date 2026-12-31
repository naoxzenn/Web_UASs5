import {
  Body,
  Controller,
  Delete,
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
import {
  AddListingImageDto,
  CreateListingDto,
  CreateRoomTypeDto,
  PartnerListingsQueryDto,
  UpdateListingDto,
  UpdateListingImageDto,
  UpdateRoomTypeDto,
} from './dto/listing.dto.js';
import { ListingsService } from './listings.service.js';

@ApiTags('Partner Listings')
@ApiBearerAuth()
@Roles(UserRole.PARTNER)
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
  @ApiOperation({ summary: 'List partner own listings with filters and pagination' })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PartnerListingsQueryDto,
  ) {
    return this.listingsService.listPartnerListings(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get detail of a partner own listing' })
  getDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.listingsService.getPartnerListingDetail(user.id, id);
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

  @Post(':id/archive')
  @ApiOperation({ summary: 'Archive a partner listing' })
  archive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.listingsService.archiveOrDeleteListing(user.id, id);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a DRAFT listing (without bookings) or archive otherwise',
  })
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.listingsService.archiveOrDeleteListing(user.id, id);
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

  @Patch(':id/room-types/:roomTypeId')
  @ApiOperation({ summary: 'Update a room type of a STAY listing' })
  updateRoomType(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('roomTypeId', ParseUUIDPipe) roomTypeId: string,
    @Body() dto: UpdateRoomTypeDto,
  ) {
    return this.listingsService.updateRoomType(user.id, id, roomTypeId, dto);
  }

  @Post(':id/images')
  @ApiOperation({ summary: 'Attach a signed-uploaded Cloudinary image to a listing' })
  addImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddListingImageDto,
  ) {
    return this.listingsService.addListingImage(user.id, id, dto);
  }

  @Get(':id/images')
  @ApiOperation({ summary: 'List images of a partner own listing' })
  listImages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.listingsService.listListingImages(user.id, id);
  }

  @Patch(':id/images/:imageId')
  @ApiOperation({ summary: 'Update listing image order, altText, or primary flag' })
  updateImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Body() dto: UpdateListingImageDto,
  ) {
    return this.listingsService.updateListingImage(user.id, id, imageId, dto);
  }

  @Delete(':id/images/:imageId')
  @ApiOperation({ summary: 'Delete listing image from DB and safely from Cloudinary' })
  deleteImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ) {
    return this.listingsService.deleteListingImage(user.id, id, imageId);
  }
}
