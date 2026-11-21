import { createBookingApp } from './presentation/app';

const DEFAULT_PORT = 3104;

async function bootstrap() {
  const app = await createBookingApp();
  try {
    await app.listen(Number(process.env.PORT ?? DEFAULT_PORT), '0.0.0.0');
  } catch (error) {
    await app.close();
    throw error;
  }
}
void bootstrap().catch(() => {
  console.error(
    'Không thể khởi động booking; kiểm tra cấu hình, migration, PostgreSQL và URL identity/catalog/workforce',
  );
  process.exitCode = 1;
});
