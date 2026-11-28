import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AdminController } from './admin.controller';
import { AccountController, AuthController, bootstrapOwner } from './auth.controller';
import { CartController, OrderController } from './commerce.controller';
import { pool } from './db';
import { startNotificationWorker } from './notifications';
import { StorefrontController } from './storefront.controller';
import { configureOpenApi } from './openapi';
import { ProductImagesController } from './product-images.controller';

@Module({
  controllers: [
    StorefrontController,
    AuthController,
    AccountController,
    CartController,
    OrderController,
    AdminController,
    ProductImagesController,
  ],
})
class AppModule {}

async function bootstrap() {
  if (!process.env.DATABASE_URL && !process.env.PGHOST) {
    throw new Error('Configure DATABASE_URL or the standard PostgreSQL PG* variables');
  }
  if (process.argv[2] === 'create-admin') {
    try {
      const owner = await bootstrapOwner(process.env.STORE_CODE ?? 'stride', {
        email: process.env.ADMIN_EMAIL,
        password: process.env.ADMIN_PASSWORD,
        fullName: 'Store Owner',
      });
      console.log('Owner account ready:', owner.email);
    } finally {
      await pool.end();
    }
    return;
  }
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.enableCors({
    origin: (process.env.WEB_ORIGINS ?? 'http://localhost:4200').split(',').map(value => value.trim()),
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Store-Code', 'X-Order-Token'],
  });
  configureOpenApi(app);
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
  startNotificationWorker(pool);
}

bootstrap().catch(error => {
  console.error(error);
  process.exit(1);
});
