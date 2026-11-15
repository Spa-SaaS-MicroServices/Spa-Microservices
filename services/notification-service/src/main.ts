import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

// Infrastructure scaffold only. Business endpoints are specified in docs/contracts.
@Controller('health')
class HealthController {
  @Get()
  health() {
    return { status: 'ok', service: 'notification-service', mode: 'scaffold' };
  }
}
@Module({ controllers: [HealthController] })
class AppModule {}
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3106), '0.0.0.0');
}
void bootstrap();
