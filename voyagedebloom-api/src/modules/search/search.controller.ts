import {
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ListingCategory } from '@prisma/client';
import { Public } from '../../common/decorators/public.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';
import {
  DiscoveryRecommendationQueryDto,
  SearchListingsDto,
} from './dto/search-listings.dto.js';
import { SearchService } from './search.service.js';

@ApiTags('Public Discovery & Search')
@Controller('discovery')
export class DiscoveryController {
  constructor(private readonly searchService: SearchService) {}

  @Public()
  @Get('search')
  @ApiOperation({
    summary:
      'Public search across PUBLISHED listings with category-specific filters and read-only availability checking',
  })
  search(@Query() query: SearchListingsDto) {
    return this.searchService.searchListings(query);
  }

  @Public()
  @Get('listings/:slug')
  @ApiOperation({
    summary: 'Get public PUBLISHED listing detail by slug or UUID',
  })
  detail(@Param('slug') slug: string) {
    return this.searchService.getListingDetail(slug);
  }

  @Public()
  @Get('featured')
  @ApiOperation({ summary: 'Get featured PUBLISHED listings' })
  featured(@Query() query: PaginationQueryDto) {
    return this.searchService.getFeaturedListings(query);
  }

  @Public()
  @Get('latest')
  @ApiOperation({ summary: 'Get latest PUBLISHED listings' })
  latest(@Query() query: PaginationQueryDto) {
    return this.searchService.getLatestListings(query);
  }

  @Public()
  @Get('categories/:category')
  @ApiOperation({ summary: 'Get PUBLISHED listings by category (STAY/EXPLORE/MOVE)' })
  byCategory(
    @Param('category', new ParseEnumPipe(ListingCategory))
    category: ListingCategory,
    @Query() query: PaginationQueryDto,
  ) {
    return this.searchService.getByCategory(category, query);
  }

  @Public()
  @Get('recommendations')
  @ApiOperation({
    summary: 'Get location-based PUBLISHED listing recommendations',
  })
  recommendations(@Query() query: DiscoveryRecommendationQueryDto) {
    return this.searchService.getLocationRecommendations(query);
  }
}

@ApiTags('Public Listings & Search (Alias)')
@Controller('listings')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Search and filter published listings' })
  search(@Query() query: SearchListingsDto) {
    return this.searchService.searchListings(query);
  }

  @Public()
  @Get(':slugOrId')
  @ApiOperation({ summary: 'Get published listing detail by slug or UUID' })
  detail(@Param('slugOrId') slugOrId: string) {
    return this.searchService.getListingDetail(slugOrId);
  }
}
