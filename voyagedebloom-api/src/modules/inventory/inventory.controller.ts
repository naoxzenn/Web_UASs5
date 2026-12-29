import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  AdminInventoryQueryDto,
  CheckAvailabilityQueryDto,
  CreateTourDepartureDto,
  CreateTourScheduleDto,
  CreateVehicleMaintenanceDto,
  DateBlockDto,
  InventoryOverviewQueryDto,
  UpdateTourDepartureDto,
  UpdateTourScheduleDto,
  UpdateVehicleStatusDto,
  UpsertRoomInventoryDto,
  UpsertVehicleAvailabilityDto,
} from './dto/inventory.dto.js';
import { InventoryService } from './inventory.service.js';

@ApiTags('Partner Inventory')
@ApiBearerAuth()
@Roles(UserRole.PARTNER)
@Controller('partners/me/inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get()
  @ApiOperation({ summary: 'List partner inventory overview across listings' })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InventoryOverviewQueryDto,
  ) {
    return this.inventoryService.listPartnerInventory(user.id, query);
  }

  // --- STAY ---
  @Put('room-types/:roomTypeId')
  @ApiOperation({ summary: 'Upsert room inventory for a date range (STAY)' })
  upsertRoomInventory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('roomTypeId', ParseUUIDPipe) roomTypeId: string,
    @Body() dto: UpsertRoomInventoryDto,
  ) {
    return this.inventoryService.upsertRoomInventory(user.id, roomTypeId, dto);
  }

  @Post('room-types/:roomTypeId/block')
  @ApiOperation({ summary: 'Block room inventory dates (STAY)' })
  blockRoomDates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('roomTypeId', ParseUUIDPipe) roomTypeId: string,
    @Body() dto: DateBlockDto,
  ) {
    return this.inventoryService.setRoomDatesBlocked(
      user.id,
      roomTypeId,
      dto,
      true,
    );
  }

  @Delete('room-types/:roomTypeId/block')
  @ApiOperation({ summary: 'Unblock room inventory dates (STAY)' })
  unblockRoomDates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('roomTypeId', ParseUUIDPipe) roomTypeId: string,
    @Body() dto: DateBlockDto,
  ) {
    return this.inventoryService.setRoomDatesBlocked(
      user.id,
      roomTypeId,
      dto,
      false,
    );
  }

  // --- EXPLORE ---
  @Post('tour-packages/:tourPackageId/schedules')
  @ApiOperation({ summary: 'Create a recurring tour schedule (EXPLORE)' })
  createTourSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('tourPackageId', ParseUUIDPipe) tourPackageId: string,
    @Body() dto: CreateTourScheduleDto,
  ) {
    return this.inventoryService.createTourSchedule(
      user.id,
      tourPackageId,
      dto,
    );
  }

  @Patch('tour-schedules/:scheduleId')
  @ApiOperation({ summary: 'Update a tour schedule (EXPLORE)' })
  updateTourSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('scheduleId', ParseUUIDPipe) scheduleId: string,
    @Body() dto: UpdateTourScheduleDto,
  ) {
    return this.inventoryService.updateTourSchedule(user.id, scheduleId, dto);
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

  @Patch('tour-departures/:departureId')
  @ApiOperation({ summary: 'Update tour departure quota, price, or status' })
  updateTourDeparture(
    @CurrentUser() user: AuthenticatedUser,
    @Param('departureId', ParseUUIDPipe) departureId: string,
    @Body() dto: UpdateTourDepartureDto,
  ) {
    return this.inventoryService.updateTourDeparture(
      user.id,
      departureId,
      dto,
    );
  }

  // --- MOVE ---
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

  @Post('vehicles/:vehicleId/block')
  @ApiOperation({ summary: 'Block vehicle availability dates (MOVE)' })
  blockVehicleDates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: DateBlockDto,
  ) {
    return this.inventoryService.setVehicleDatesBlocked(
      user.id,
      vehicleId,
      dto,
      true,
    );
  }

  @Delete('vehicles/:vehicleId/block')
  @ApiOperation({ summary: 'Unblock vehicle availability dates (MOVE)' })
  unblockVehicleDates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: DateBlockDto,
  ) {
    return this.inventoryService.setVehicleDatesBlocked(
      user.id,
      vehicleId,
      dto,
      false,
    );
  }

  @Patch('vehicles/:vehicleId/status')
  @ApiOperation({ summary: 'Update vehicle operational status (ACTIVE/MAINTENANCE/INACTIVE)' })
  updateVehicleStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: UpdateVehicleStatusDto,
  ) {
    return this.inventoryService.updateVehicleStatus(
      user.id,
      vehicleId,
      dto.status,
    );
  }

  @Post('vehicles/:vehicleId/maintenances')
  @ApiOperation({ summary: 'Schedule vehicle maintenance window and close dates' })
  createMaintenance(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: CreateVehicleMaintenanceDto,
  ) {
    return this.inventoryService.createVehicleMaintenance(
      user.id,
      vehicleId,
      dto,
    );
  }

  @Get('vehicles/:vehicleId/maintenances')
  @ApiOperation({ summary: 'List vehicle maintenance schedules' })
  listMaintenances(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
  ) {
    return this.inventoryService.listVehicleMaintenances(user.id, vehicleId);
  }

  @Delete('vehicles/:vehicleId/maintenances/:maintenanceId')
  @ApiOperation({ summary: 'Deactivate a vehicle maintenance schedule' })
  cancelMaintenance(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Param('maintenanceId', ParseUUIDPipe) maintenanceId: string,
  ) {
    return this.inventoryService.cancelVehicleMaintenance(
      user.id,
      vehicleId,
      maintenanceId,
    );
  }
}

@ApiTags('Public Availability')
@Controller('inventory')
export class PublicInventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Public()
  @Get('listings/:listingId/availability')
  @ApiOperation({
    summary: 'Check availability and date-based pricing for a PUBLISHED listing',
  })
  checkAvailability(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Query() query: CheckAvailabilityQueryDto,
  ) {
    return this.inventoryService.checkPublicAvailability(listingId, query);
  }
}

@ApiTags('Admin Inventory')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin/inventory')
export class AdminInventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get()
  @ApiOperation({ summary: 'Monitor inventory across all partners' })
  listAll(@Query() query: AdminInventoryQueryDto) {
    return this.inventoryService.listAdminInventory(query);
  }

  @Get('listings/:listingId')
  @ApiOperation({ summary: 'Inspect detailed inventory for a listing' })
  detail(@Param('listingId', ParseUUIDPipe) listingId: string) {
    return this.inventoryService.getAdminListingInventoryDetail(listingId);
  }
}
