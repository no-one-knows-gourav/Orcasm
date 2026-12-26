import { tmpdir } from 'node:os';
import { join } from 'node:path';

// On macOS, tmpdir() is a private folder for the current user.
export const socketPath = join(tmpdir(), 'orcasm-echo.sock');
