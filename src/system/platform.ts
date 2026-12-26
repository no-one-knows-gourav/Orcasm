/** Returns true when running natively on an Apple Silicon Mac. */
export function isAppleSilicon(): boolean {
  return process.platform === 'darwin' && process.arch === 'arm64';
}
