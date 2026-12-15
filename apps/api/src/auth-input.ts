export function isValidUsername(value: unknown): value is string {
  return typeof value === 'string'
    && !value.includes('\0')
    && Array.from(value).length >= 1
    && Array.from(value).length <= 100
    && Buffer.from(value, 'utf8').toString('utf8') === value;
}
