#!/usr/bin/env node
import { VERSION } from '../version.js';
import { doctor } from './doctor.js';
import { installShutdownHandlers } from './shutdown.js';

installShutdownHandlers();

const HELP = `orcasm ${VERSION}

Usage: orcasm <command>

Commands:
  doctor         Check that this Mac is ready to run Orcasm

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
  default:
    console.error(`Unknown command: ${argument}\n\n${HELP}`);
    process.exitCode = 1; // non-zero tells the shell that we failed
}
