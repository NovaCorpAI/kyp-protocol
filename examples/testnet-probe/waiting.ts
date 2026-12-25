/**
 * Says so when a demo has printed nothing for a while.
 *
 * The demos wait on Stellar testnet, friendbot and a hosted facilitator, and any of
 * them can take minutes on a slow day. Without a word, a long wait looks like a hang.
 * Importing this file is enough: it watches this process's own output and, after
 * QUIET_MS of silence, prints one line, then one more every QUIET_MS until output
 * resumes. It changes nothing else and never keeps the process alive.
 */
const QUIET_MS = 20_000;
const CHECK_MS = 5_000;

const started = Date.now();
let lastOutput = started;
let lastNotice = 0;
let lastTick = started;

const track = (stream: NodeJS.WriteStream): void => {
  const write = stream.write.bind(stream);
  stream.write = ((...args: Parameters<typeof write>) => {
    lastOutput = Date.now();
    return write(...args);
  }) as typeof stream.write;
};
track(process.stdout);
track(process.stderr);

const timer = setInterval(() => {
  const now = Date.now();
  // A late tick means this process was blocked on a child that writes to the terminal
  // itself (spawnSync). That child speaks for its own waits, so start counting again.
  if (now - lastTick > 2 * CHECK_MS) lastOutput = now;
  lastTick = now;
  const quiet = now - lastOutput;
  if (quiet < QUIET_MS || now - lastNotice < QUIET_MS) return;
  lastNotice = now;
  const seconds = Math.round(quiet / 1000);
  process.stderr.write(`  (still working: nothing new for ${seconds}s. Stellar testnet can be slow; this continues by itself.)\n`);
  // The notice is not progress: keep counting the silence from the last real output.
  lastOutput = now - quiet;
}, CHECK_MS);
timer.unref();
