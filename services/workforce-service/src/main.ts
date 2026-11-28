import { createWorkforceApp } from './presentation/app';

async function bootstrap() {
  const app = await createWorkforceApp();
  try {
    await app.listen(Number(process.env.PORT ?? 3103), '0.0.0.0');
  } catch (error) {
    await app.close();
    throw error;
  }
}

void bootstrap().catch((error: unknown) => {
  console.error(
    'Không thể khởi động Workforce:',
    error instanceof Error ? error.message : 'lỗi hệ thống',
  );
  process.exitCode = 1;
});
