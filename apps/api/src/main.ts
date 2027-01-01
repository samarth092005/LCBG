import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { StructuredExceptionFilter } from './common/structured-exception.filter';

/**
 * FND-03: Load secrets from Cloud Foundry user-provided service (`tradedesk-secrets`)
 * into process.env when running on BTP so `cf push -f manifest.yml` never wipes secrets.
 */
function loadCfSecrets(): void {
  const raw = process.env.VCAP_SERVICES;
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Record<string, Array<{ name?: string; credentials?: Record<string, unknown> }>>;
    const ups = parsed['user-provided'] || [];
    const secretSvc = ups.find((s) => s.name === 'tradedesk-secrets' || s.name === 'tradevault-secrets');
    if (secretSvc?.credentials) {
      for (const [k, v] of Object.entries(secretSvc.credentials)) {
        if (!process.env[k] && typeof v === 'string' && v.trim()) {
          process.env[k] = v;
        }
      }
    }
  } catch {
    // Ignore malformed VCAP_SERVICES
  }
}

async function bootstrap() {
  loadCfSecrets();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new StructuredExceptionFilter());

  // SEC-09: Baseline security headers (helmet-equivalent without extra runtime dependency)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '0');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // BE-1 / SEC-08: Global request validation pipe
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173,http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({ origin: corsOrigins });

  // SEC-09: Expose Swagger docs outside production only
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('TradeDesk API')
      .setDescription('Read-only SAP TRM add-on portal API for LC & BG reconciliation. Zero write-back to SAP.')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();
    const doc = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, doc);
  }

  // Single-app BTP mode: serve built React UI from ./public (or SERVE_STATIC_DIR)
  // so Web + API + Engine all run inside one Cloud Foundry application.
  const staticDir = process.env.SERVE_STATIC_DIR || path.resolve(process.cwd(), 'public');
  const indexHtml = path.join(staticDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(staticDir));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/api/docs')) {
        return res.sendFile(indexHtml);
      }
      next();
    });
    console.log(`TradeDesk serving React UI from ${staticDir}`);
  }

  const port = Number(process.env.PORT || process.env.API_PORT || 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`TradeDesk API listening on http://0.0.0.0:${port}/api/v1`);
}

bootstrap();
