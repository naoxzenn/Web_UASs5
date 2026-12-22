import { Module } from '@nestjs/common';
import { PartnersModule } from '../partners/partners.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

@Module({
  imports: [PartnersModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
