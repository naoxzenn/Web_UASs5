import { Body, Controller, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  CreateTourDepartureDto,
  UpsertRoomInventoryDto,
  UpsertVehicleAvailabilityDto,
} from './dto/inventory.dto.js';
import { InventoryService } from './inventory.service.js';

@ApiTags('Partner Inventory')
@ApiBearerAuth()
@Roles(UserRole.PARTNER, UserRole.ADMIN)
@Controller('partners/me/inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Put('room-types/:roomTypeId')
  @ApiOperation({ summary: 'Upsert room inventory for a date range (STAY)' })
  upsertRoomInventory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('roomTypeId', ParseUUIDPipe) roomTypeId: string,
    @Body() dto: UpsertRoomInventoryDto,
  ) {
    return this.inventoryService.upsertRoomInventory(user.id, roomTypeId, dto);
  }

  @Post('tour-packages/:tourPackageId/departures')
  @ApiOperation({ summary: 'Create a tour departure with quota (EXPLORE)' })
  createTourDeparture(
    @CurrentUser() user: AuthenticatedUser,
    @Param('tourPackageId', ParseUUIDPipe) tourPackageId: string,
    @Body() dto: CreateTourDepartureDto,
  ) {
    return this.inventoryService.createTourDeparture(
      user.id,
      tourPackageId,
      dto,
    );
  }

  @Put('vehicles/:vehicleId')
  @ApiOperation({ summary: 'Upsert vehicle availability for a date range (MOVE)' })
  upsertVehicleAvailability(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: UpsertVehicleAvailabilityDto,
  ) {
    return this.inventoryService.upsertVehicleAvailability(
      user.id,
      vehicleId,
      dto,
    );
  }
}
