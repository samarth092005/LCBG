import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173,http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({ origin: corsOrigins });

  const config = new DocumentBuilder()
    .setTitle('TradeVault API')
    .setDescription('Read-only SAP TRM add-on portal API for LC & BG reconciliation. Zero write-back to SAP.')
    .setVersion('1.0.0')
    .addApiKey({ type: 'apiKey', name: 'X-Dev-User', in: 'header' }, 'X-Dev-User')
    .build();
  const doc = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, doc);

  const port = Number(process.env.API_PORT || 3000);
  await app.listen(port);
  console.log(`TradeVault API listening on http://localhost:${port}/api/v1 (docs: /api/docs)`);
}

bootstrap();
