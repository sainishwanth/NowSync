// Runs inside the extension host of the VS Code that run.mjs started.
const { appendFileSync } = require('node:fs');
const { NOWSYNC_TEST_RESULTS: results, NOWSYNC_TEST_SCENARIO: scenario } = process.env;
const limit = 45000;

const write = line => appendFileSync(results, JSON.stringify(line) + '\n');

exports.run = async () => {
  const { tests, start, stop } = require(`./${scenario}.js`);
  let failed = 0;
  const attempt = async (name, run, test = true) => {
    const begin = Date.now();
    let timer;
    let error;
    try {
      await Promise.race([run(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('time limit')), limit); })]);
    } catch (e) {
      // Assertion diffs and subprocess errors can contain the entire document.
      const location = e?.stack?.match(/(?:[\\/])([\w.-]+\.[cm]?js:\d+:\d+)\)?$/m)?.[1];
      // Only the names that the tests wait for are safe to show.
      const reason = e?.message === 'time limit' || e?.message?.startsWith('never happened: ') ? e.message : e instanceof Error ? 'failed' : 'rejected';
      error = location ? reason + ' at ' + location : reason;
      failed++;
    }
    clearTimeout(timer);
    write({ name, test, ms: Date.now() - begin, error });
    return !error;
  };
  try {
    if (await attempt('set-up', start, false)) for (const [name, run] of Object.entries(tests)) await attempt(name, run);
  } finally {
    await attempt('tear-down', stop, false);
  }
  write({ finished: true });
  if (failed) throw new Error(failed + ' failed');
};
