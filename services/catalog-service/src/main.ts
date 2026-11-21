import { createCatalogApp } from './presentation/app';

const DEFAULT_PORT = 3102;

async function bootstrap() {
  const app = await createCatalogApp();
  try {
    await app.listen(Number(process.env.PORT ?? DEFAULT_PORT), '0.0.0.0');
  } catch (error) {
    await app.close();
    throw error;
  }
}
void bootstrap().catch(() => {
  console.error(
    'Không thể khởi động catalog; kiểm tra cấu hình, migration, PostgreSQL và IDENTITY_URL',
  );
  process.exitCode = 1;
});
