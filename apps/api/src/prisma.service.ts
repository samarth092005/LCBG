import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  isConnected = false;

  async onModuleInit() {
    try {
      await this.$connect();
      this.isConnected = true;
      this.logger.log('Connected to PostgreSQL via Prisma.');
    } catch (err: any) {
      this.isConnected = false;
      this.logger.warn(
        `PostgreSQL unavailable (${err?.message || 'connection failed'}). Falling back to read-only engine snapshot for dev preview. Start Postgres/Docker and restart API for full DB persistence.`,
      );
    }
  }

  async onModuleDestroy() {
    if (this.isConnected) {
      await this.$disconnect();
    }
  }
}
