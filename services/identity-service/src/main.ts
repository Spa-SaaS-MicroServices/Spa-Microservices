import { createIdentityApp } from './presentation/app';
async function bootstrap() {
  const app = await createIdentityApp();
  await app.listen(Number(process.env.PORT ?? 3101), '0.0.0.0');
}
void bootstrap().catch(() => {
  console.error('Không thể khởi động identity; kiểm tra cấu hình, migration, PostgreSQL và Redis');
  process.exitCode = 1;
});
