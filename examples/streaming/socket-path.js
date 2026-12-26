import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const socketPath = join(tmpdir(), 'orcasm-streaming.sock');
