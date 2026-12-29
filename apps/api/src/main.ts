import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { AppConfig } from './config/app-config.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    bufferLogs: true,
  });
  configureApp(app);
  app.enableShutdownHooks();
  const port = app.get(AppConfig).port;
  await app.listen(port, '0.0.0.0');
  app.get(Logger).log(`API listening on port ${port}`, 'Bootstrap');
}

void bootstrap();
