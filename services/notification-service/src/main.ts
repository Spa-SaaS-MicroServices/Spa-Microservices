import { createNotificationApp } from './presentation/app';

const DEFAULT_PORT = 3106;

async function bootstrap() {
  const app = await createNotificationApp();
  await app.listen(Number(process.env.PORT ?? DEFAULT_PORT), '0.0.0.0');
}
void bootstrap().catch(() => {
  console.error(
    'Không thể khởi động notification; kiểm tra cấu hình mail, migration, PostgreSQL, Redis và identity',
  );
  process.exitCode = 1;
});
