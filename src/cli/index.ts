#!/usr/bin/env node
import { VERSION } from '../version.js';
import { doctor } from './doctor.js';
import { serve } from './serve.js';
import { installShutdownHandlers, shutdown } from './shutdown.js';

installShutdownHandlers();

const HELP = `orcasm ${VERSION}

Usage: orcasm <command>

Commands:
  doctor         Check that this Mac is ready to run Orcasm
  serve          Run a model with an OpenAI-compatible API on localhost
                   -m, --model <name>   Model to load (must be downloaded)
                   -p, --port <number>  Port to listen on (default 8080)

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
    process.exitCode = await doctor();
    break;
  case 'serve':
    try {
      await serve(process.argv.slice(3));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      await shutdown(1);
    }
    break;
  default:
    console.error(`Unknown command: ${argument}\n\n${HELP}`);
    process.exitCode = 1; // non-zero tells the shell that we failed
}
