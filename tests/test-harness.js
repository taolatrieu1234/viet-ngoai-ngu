export function createTestRunner() {
  const cases = [];

  function test(name, fn) {
    cases.push({ name, fn });
  }

  async function run() {
    const results = [];
    let passed = 0;
    let failed = 0;

    for (const tc of cases) {
      const started = performance.now();
      try {
        await tc.fn();
        passed += 1;
        results.push({
          name: tc.name,
          ok: true,
          durationMs: Math.round(performance.now() - started),
        });
      } catch (err) {
        failed += 1;
        results.push({
          name: tc.name,
          ok: false,
          error: err?.stack || err?.message || String(err),
          durationMs: Math.round(performance.now() - started),
        });
      }
    }

    return {
      total: cases.length,
      passed,
      failed,
      results,
    };
  }

  return { test, run };
}

export const assert = {
  ok(value, message = 'Expected value to be truthy') {
    if (!value) {
      throw new Error(message);
    }
  },
  equal(actual, expected, message) {
    if (actual !== expected) {
      throw new Error(
        message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      );
    }
  },
  deepEqual(actual, expected, message) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
      throw new Error(message || `Expected ${b}, got ${a}`);
    }
  },
  includes(haystack, needle, message) {
    if (!String(haystack).includes(String(needle))) {
      throw new Error(message || `Expected "${haystack}" to include "${needle}"`);
    }
  },
  notIncludes(haystack, needle, message) {
    if (String(haystack).includes(String(needle))) {
      throw new Error(message || `Expected "${haystack}" NOT to include "${needle}"`);
    }
  },
};
