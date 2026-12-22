export const maxFileSize = 5_000_000_000;
export const partSize = 8 * 1024 * 1024;
export const lifetime = 5 * 24 * 60 * 60 * 1000;

export function partLength(size: number, part: number) {
  if (!Number.isInteger(part) || part < 1 || part > Math.ceil(size / partSize)) return 0;
  return Math.min(partSize, size - (part - 1) * partSize);
}
