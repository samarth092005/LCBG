import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AgentOrchestratorService } from './agent-orchestrator.service';
import { AgentToolsService } from './agent-tools.service';
import { AiService } from './ai.service';
import { AuthService } from './auth.service';
import { AdminController } from './controllers/admin.controller';
import { AgentsController } from './controllers/agents.controller';
import { AlertsController } from './controllers/alerts.controller';
import { AuthController } from './controllers/auth.controller';
import { DashboardController } from './controllers/dashboard.controller';
import { InstrumentsController } from './controllers/instruments.controller';
import { LimitsController } from './controllers/limits.controller';
import { ReconController } from './controllers/recon.controller';
import { ReportsController } from './controllers/reports.controller';
import { UploadsController } from './controllers/uploads.controller';
import { BearerAuthGuard } from './common/auth.guard';
import { DataService } from './data.service';
import { EngineClientService } from './engine-client.service';
import { OidcGuard } from './oidc.guard';
import { PrismaService } from './prisma.service';
import { RagService } from './rag.service';
import { ReportsService } from './reports.service';

@Module({
  controllers: [
    AuthController,
    DashboardController,
    InstrumentsController,
    LimitsController,
    ReconController,
    AlertsController,
    UploadsController,
    ReportsController,
    AgentsController,
    AdminController,
  ],
  providers: [
    PrismaService,
    DataService,
    ReportsService,
    AiService,
    RagService,
    AgentToolsService,
    AgentOrchestratorService,
    EngineClientService,
    AuthService,
    { provide: APP_GUARD, useClass: BearerAuthGuard },
  ],
})
export class AppModule {}
