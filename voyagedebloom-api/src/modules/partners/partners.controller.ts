import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  CreatePartnerApplicationDto,
  UpdatePartnerProfileDto,
} from './dto/partner.dto.js';
import { PartnersService } from './partners.service.js';

@ApiTags('Partners')
@ApiBearerAuth()
@Controller('partners')
export class PartnersController {
  constructor(private readonly partnersService: PartnersService) {}

  @Post('apply')
  @ApiOperation({ summary: 'Submit a partner registration application' })
  apply(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePartnerApplicationDto,
  ) {
    return this.partnersService.applyAsPartner(user.id, dto);
  }

  @Get('applications/me')
  @ApiOperation({ summary: 'List current user partner applications' })
  getMyApplications(@CurrentUser() user: AuthenticatedUser) {
    return this.partnersService.getMyApplications(user.id);
  }

  @Roles(UserRole.PARTNER, UserRole.ADMIN)
  @Get('me')
  @ApiOperation({ summary: 'Get current partner business profile' })
  getMyProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.partnersService.getMyPartnerProfile(user.id);
  }

  @Roles(UserRole.PARTNER, UserRole.ADMIN)
  @Patch('me')
  @ApiOperation({ summary: 'Update current partner business profile' })
  updateMyProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePartnerProfileDto,
  ) {
    return this.partnersService.updateMyPartnerProfile(user.id, dto);
  }
}
