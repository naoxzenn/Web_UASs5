import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  CreatePartnerApplicationDto,
  UpdatePartnerApplicationDto,
  UpdatePartnerProfileDto,
} from './dto/partner.dto.js';
import { PartnersService } from './partners.service.js';

@ApiTags('Partners')
@ApiBearerAuth()
@Controller('partners')
export class PartnersController {
  constructor(private readonly partnersService: PartnersService) {}

  @Roles(UserRole.CUSTOMER)
  @Post('apply')
  @ApiOperation({ summary: 'Submit a partner registration application' })
  apply(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePartnerApplicationDto,
  ) {
    return this.partnersService.applyAsPartner(user.id, dto);
  }

  @Roles(UserRole.CUSTOMER, UserRole.PARTNER)
  @Get('applications/me')
  @ApiOperation({ summary: 'List current user partner applications' })
  getMyApplications(@CurrentUser() user: AuthenticatedUser) {
    return this.partnersService.getMyApplications(user.id);
  }

  @Roles(UserRole.CUSTOMER)
  @Patch('applications/:id')
  @ApiOperation({
    summary: 'Update and resubmit a REJECTED partner application',
  })
  updateRejectedApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePartnerApplicationDto,
  ) {
    return this.partnersService.updateRejectedApplication(user.id, id, dto);
  }

  @Roles(UserRole.PARTNER)
  @Get('me')
  @ApiOperation({
    summary: 'Get current partner business profile and listing summary',
  })
  getMyProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.partnersService.getMyPartnerProfile(user.id);
  }

  @Roles(UserRole.PARTNER)
  @Patch('me')
  @ApiOperation({ summary: 'Update current partner business profile' })
  updateMyProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePartnerProfileDto,
  ) {
    return this.partnersService.updateMyPartnerProfile(user.id, dto);
  }

  @Roles(UserRole.PARTNER)
  @Get('me/cancellation-policies')
  @ApiOperation({
    summary: 'List active master cancellation policies available for listings',
  })
  listCancellationPolicies(@CurrentUser() user: AuthenticatedUser) {
    return this.partnersService.listActiveCancellationPolicies(user.id);
  }
}
