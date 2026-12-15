import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export function assertNoBootstrapArguments(args: readonly string[]): void {
  if (args.length > 0) {
    throw new Error('Bootstrap does not accept arguments');
  }
}

export async function readBootstrapCredentials(
  input: NodeJS.ReadableStream & { isTTY?: boolean },
  output: NodeJS.WritableStream & { isTTY?: boolean },
): Promise<{ username: string; password: string }> {
  if (!input.isTTY || !output.isTTY) {
    throw new Error('Bootstrap requires an interactive terminal');
  }
  let muted = false;
  const terminalOutput = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      if (!muted) {
        output.write(chunk);
      }
      callback();
    },
  });
  const readline = createInterface({ input, output: terminalOutput, terminal: true });
  const abort = new AbortController();
  readline.once('close', () => abort.abort());
  readline.on('SIGINT', () => {
    abort.abort();
    readline.close();
  });
  try {
    const username = await readline.question('Логин: ', { signal: abort.signal });
    output.write('Пароль: ');
    muted = true;
    const password = await readline.question('', { signal: abort.signal });
    muted = false;
    output.write('\n');
    return { username, password };
  } finally {
    readline.close();
    terminalOutput.end();
  }
}
