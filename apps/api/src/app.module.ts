import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { ApiController } from './api.controller';
import { AuthService } from './auth.service';
import { DataService } from './data.service';
import { PrismaService } from './prisma.service';
import { ReportsService } from './reports.service';

@Module({
  controllers: [ApiController],
  providers: [PrismaService, DataService, ReportsService, AiService, AuthService],
})
export class AppModule {}
