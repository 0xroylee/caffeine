// Simulate the TTY properties over pipes and keep ticks deterministic.
const { stdin, stdout } = process;
stdin.isTTY = stdout.isTTY = true;
stdin.setRawMode = (raw) => { stdin.isRaw = raw; };
stdout.columns = 120;
stdout.rows = 30;
stdout.getColorDepth = () => 1;

const schedule = globalThis.setInterval;
let tick;
globalThis.setInterval = (callback, delay, ...args) => {
  if (delay !== 3000) return schedule(callback, delay, ...args);
  tick = () => callback(...args);
  return undefined;
};

let reads = 0;
if (process.env.BOARD_TEST_BINDING) {
  const { reportingPlugin } = await import(process.env.BOARD_TEST_BINDING);
  const reporting = reportingPlugin.implementations.reporting;
  const read = reporting.readSamples;
  reporting.readSamples = () => {
    reads++;
    return read();
  };
}
stdin.on("keypress", (_, key) => {
  if (key.name === "x") console.error("reads=" + reads);
  if (key.name === "t") tick?.();
  if (key.name === "z" || key.name === "v") {
    const wide = stdout.columns === 120;
    stdout.columns = wide ? 60 : 120;
    stdout.rows = wide ? (key.name === "z" ? 20 : 12) : 30;
    stdout.emit("resize");
  }
});
