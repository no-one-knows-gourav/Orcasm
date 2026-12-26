#!/usr/bin/env node
import { VERSION } from '../version.js';
import { dev, replay } from './dev.js';
import { doctor } from './doctor.js';
import { serve } from './serve.js';
import { installShutdownHandlers, shutdown } from './shutdown.js';

installShutdownHandlers();

const HELP = `orcasm ${VERSION}

Usage: orcasm <command>

Commands:
  doctor [file]  Check that this Mac is ready to run Orcasm, and the team in a file
  serve          Run a model with an OpenAI-compatible API on localhost
                   -m, --model <name>   Model to load (must be downloaded)
                   -p, --port <number>  Port to listen on (default 8080)
  dev <file>     Show the team that a file exports in the browser, and run it
                   -p, --port <number>    Port to listen on (default 7070)
                   --record <folder>      Save every run as a file, without texts
                   --include-text         Save the texts as well
                   --fake                 Use a pretend model
  replay <file>  Step through a recorded run in the browser

Options:
  -h, --help     Show this help
  -v, --version  Show the version`;

// process.argv is [node path, script path, ...what the user typed]
const argument = process.argv[2];

switch (argument) {
  case undefined:
  case '-h':
  case '--help':
    console.log(HELP);
    break;
  case '-v':
  case '--version':
    console.log(VERSION);
    break;
  case 'doctor':
    await runUntilStopped(async (args) => {
      process.exitCode = await doctor(args);
    });
    break;
  case 'serve':
    await runUntilStopped(serve);
    break;
  case 'dev':
    await runUntilStopped(dev);
    break;
  case 'replay':
    await runUntilStopped(replay);
    break;
  default:
    console.error(`Unknown command: ${argument}\n\n${HELP}`);
    process.exitCode = 1; // non-zero tells the shell that we failed
}

async function runUntilStopped(command: (args: string[]) => Promise<void>): Promise<void> {
  try {
    await command(process.argv.slice(3));
  } catch (error) {
    const { code, port } = error as { code?: string; port?: number };
    const problem = error instanceof Error ? error.message : error;
    console.error(
      code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another one with --port` : problem,
    );
    await shutdown(1);
  }
}
