import { Module } from '@nestjs/common';
import { ApiController } from './api.controller';
import { DataService } from './data.service';

@Module({
  controllers: [ApiController],
  providers: [DataService],
})
export class AppModule {}
