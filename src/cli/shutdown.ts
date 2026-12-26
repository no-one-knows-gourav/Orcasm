type Cleanup = () => void | Promise<void>;

const CLEANUP_TIMEOUT_MS = 5_000;
const cleanups: Cleanup[] = [];
let shuttingDown = false;

/** Registers work to do before the program exits, however it exits. */
export function onShutdown(cleanup: Cleanup): void {
  cleanups.push(cleanup);
}

/**
 * The last line of defence. Cleans up when the user presses Ctrl+C, when the
 * system asks us to stop, or when an error was not handled anywhere else.
 *
 * Only for programs we start ourselves. A library must not decide how
 * somebody else's program exits, so src/index.ts must never call this.
 */
export function installShutdownHandlers(): void {
  // Also covers rejected promises that nobody handled.
  process.on('uncaughtException', (error) => {
    console.error('Unexpected error, shutting down:', error);
    // After an unknown failure our data may be wrong, so we never continue.
    void shutdown(1);
  });
  // By convention, the exit code for a signal is 128 + the signal's number.
  process.on('SIGINT', () => void shutdown(130));
  process.on('SIGTERM', () => void shutdown(143));
  process.on('SIGHUP', () => void shutdown(129)); // the terminal was closed
}

/** Runs every registered cleanup, then ends the program. */
export async function shutdown(exitCode: number): Promise<void> {
  // A second Ctrl+C, or an error during cleanup, exits immediately.
  if (shuttingDown) process.exit(exitCode);
  shuttingDown = true;

  setTimeout(() => process.exit(exitCode), CLEANUP_TIMEOUT_MS);
  // The newest first: it may still need what was set up before it.
  for (const cleanup of cleanups.toReversed()) {
    try {
      await cleanup();
    } catch (error) {
      console.error('Cleanup failed:', error);
    }
  }
  process.exit(exitCode);
}
