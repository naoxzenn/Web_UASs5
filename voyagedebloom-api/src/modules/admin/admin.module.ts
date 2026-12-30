import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import { PartnersModule } from '../partners/partners.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

@Module({
  imports: [PartnersModule, BookingsModule, RefundsModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
