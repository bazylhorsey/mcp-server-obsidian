import { TestEnvironment as NodeEnvironment } from 'jest-environment-node';

/**
 * The Node.js test environment, plus a way for tests to change the time zone.
 *
 * Jest gives every test file a copy of `process.env`. Assigning `TZ` on that
 * copy changes nothing: the time zone only follows the real environment
 * variable, which this file can reach and a test cannot. Tests go through
 * `withTimeZone()` in `src/__tests__/helpers.ts`, which also checks that the
 * change took effect.
 */
export default class TimeZoneEnvironment extends NodeEnvironment {
  async setup() {
    await super.setup();

    this.global.__setProcessTimeZone = timeZone => {
      if (timeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = timeZone;
      }
    };
  }
}
