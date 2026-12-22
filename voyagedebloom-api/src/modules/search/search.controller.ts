import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator.js';
import { SearchListingsDto } from './dto/search-listings.dto.js';
import { SearchService } from './search.service.js';

@ApiTags('Public Listings & Search')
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
