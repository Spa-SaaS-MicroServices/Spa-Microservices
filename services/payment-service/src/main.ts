import { createPaymentApp } from './presentation/app';

const DEFAULT_PORT = 3105;

async function bootstrap() {
  const app = await createPaymentApp();
  await app.listen(Number(process.env.PORT ?? DEFAULT_PORT), '0.0.0.0');
}
void bootstrap().catch(() => {
  console.error(
    'Không thể khởi động payment; kiểm tra cấu hình, migration, PostgreSQL, Redis và identity',
  );
  process.exitCode = 1;
});
