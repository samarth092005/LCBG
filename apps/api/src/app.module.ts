import { Module } from '@nestjs/common';
import { ApiController } from './api.controller';
import { DataService } from './data.service';
import { PrismaService } from './prisma.service';
import { ReportsService } from './reports.service';

@Module({
  controllers: [ApiController],
  providers: [PrismaService, DataService, ReportsService],
})
export class AppModule {}
