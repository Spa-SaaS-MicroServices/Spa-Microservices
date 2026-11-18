import { createBookingApp } from './presentation/app';

const DEFAULT_PORT = 3104;

async function bootstrap() {
  const app = await createBookingApp();
  await app.listen(Number(process.env.PORT ?? DEFAULT_PORT), '0.0.0.0');
}
void bootstrap().catch(() => {
  console.error(
    'Không thể khởi động booking; kiểm tra cấu hình, migration, PostgreSQL và URL identity/catalog/workforce',
  );
  process.exitCode = 1;
});
