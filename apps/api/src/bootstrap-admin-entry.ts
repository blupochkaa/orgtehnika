import { assertNoBootstrapArguments, readBootstrapCredentials } from './bootstrap-admin-input.js';
import { createFirstAdmin } from './bootstrap-admin.js';
import { loadProjectEnvironment } from './environment.js';
import { PrismaService } from './prisma.service.js';

async function main(): Promise<void> {
  assertNoBootstrapArguments(process.argv.slice(2));
  loadProjectEnvironment();
  const { username, password } = await readBootstrapCredentials(process.stdin, process.stdout);
  const prisma = new PrismaService();
  try {
    const created = await createFirstAdmin(prisma, username, password);
    process.stdout.write(created
      ? 'Первый администратор создан.\n'
      : 'Администратор не создан: в базе данных уже есть пользователь.\n');
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  let message = 'Не удалось создать администратора. Проверьте настройки подключения и состояние базы данных.';
  if (error instanceof RangeError) {
    message = 'Пароль не соответствует требованиям: минимум 12 символов Unicode и максимум 1024 байта UTF-8.';
  } else if (error instanceof Error) {
    if (error.message === 'Invalid username') {
      message = 'Логин должен содержать от 1 до 100 корректных символов.';
    } else if (error.message === 'Administrator role is missing') {
      message = 'В базе данных отсутствует роль администратора. Проверьте применение миграций.';
    } else if (error.message === 'Bootstrap does not accept arguments') {
      message = 'Команда не принимает аргументы. Введите логин и пароль в терминале.';
    } else if (error.message === 'Bootstrap requires an interactive terminal') {
      message = 'Для команды необходим интерактивный терминал.';
    } else if (error.name === 'AbortError') {
      message = 'Ввод отменён.';
    }
  }
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
