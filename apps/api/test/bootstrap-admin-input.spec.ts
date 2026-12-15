import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { assertNoBootstrapArguments, readBootstrapCredentials } from '../src/bootstrap-admin-input.js';

describe('bootstrap administrator input', () => {
  it('refuses command-line arguments instead of accepting credentials through them', () => {
    expect(() => assertNoBootstrapArguments([])).not.toThrow();
    expect(() => assertNoBootstrapArguments(['--unexpected'])).toThrow('does not accept arguments');
  });

  it('refuses non-interactive input before reading credentials', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: false });
    const output = Object.assign(new PassThrough(), { isTTY: false });
    await expect(readBootstrapCredentials(input, output)).rejects.toThrow('interactive terminal');
    input.destroy();
    output.destroy();
  });

  it('reads the password without echoing it to the terminal', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    const password = 'example-test-password';
    let displayed = '';
    let sentUsername = false;
    let sentPassword = false;
    output.on('data', (chunk: Buffer) => {
      displayed += chunk.toString('utf8');
      if (!sentUsername && displayed.includes('Логин: ')) {
        sentUsername = true;
        setImmediate(() => input.write('Admin\r'));
      }
      if (!sentPassword && displayed.includes('Пароль: ')) {
        sentPassword = true;
        setImmediate(() => input.write(`${password}\r`));
      }
    });

    try {
      await expect(readBootstrapCredentials(input, output)).resolves.toEqual({
        username: 'Admin',
        password,
      });
      expect(displayed).toContain('Пароль: ');
      expect(displayed).not.toContain(password);
    } finally {
      input.destroy();
      output.destroy();
    }
  });

  it('cancels password input without echoing it when Ctrl+C is pressed', async () => {
    const setRawMode = vi.fn();
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    const partialPassword = 'partial-secret';
    let displayed = '';
    let sentUsername = false;
    let sentPassword = false;
    output.on('data', (chunk: Buffer) => {
      displayed += chunk.toString('utf8');
      if (!sentUsername && displayed.includes('Логин: ')) {
        sentUsername = true;
        setImmediate(() => input.write('Admin\r'));
      }
      if (!sentPassword && displayed.includes('Пароль: ')) {
        sentPassword = true;
        setImmediate(() => input.write(`${partialPassword}\x03`));
      }
    });

    try {
      await expect(readBootstrapCredentials(input, output)).rejects.toThrow();
      expect(displayed).not.toContain(partialPassword);
      expect(setRawMode).toHaveBeenLastCalledWith(false);
    } finally {
      input.destroy();
      output.destroy();
    }
  });
});
