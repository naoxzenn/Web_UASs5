import { Module } from '@nestjs/common';
import {
  AdminInventoryController,
  InventoryController,
  PublicInventoryController,
} from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';

@Module({
  controllers: [
    InventoryController,
    PublicInventoryController,
    AdminInventoryController,
  ],
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
