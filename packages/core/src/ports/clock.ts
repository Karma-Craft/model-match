/**
 * The Clock port is Effect's own `Clock`, an injectable service with a live default. Effect's
 * timeouts and sleeps read the same service, so a `TestClock` controls all of the core's time.
 */
export { Clock } from "effect";
