/**
 * What an isolate may remember between requests: finished values, never pending promises.
 *
 * A Worker ties a fetch to the request that started it. When that request answers and ends, a fetch
 * it did not wait for is dropped, and a second request awaiting the same promise can never get it: on
 * 25 Dec 2026 a plan for Fresno left three AirNow files loading, and the next place in that isolate
 * was told "the forecast service did not answer". So a pending load is shared inside one request only
 * (`inRequest`, opened by src/middleware.ts), and the isolate keeps the value once it has arrived.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const pending = new AsyncLocalStorage<Map<object, Map<string, Promise<unknown>>>>();

/** Runs one request; loads started inside it are shared inside it. */
export const inRequest = <R>(run: () => R): R => pending.run(new Map(), run);

export class Shared<T> {
  #kept = new Map<string, { until: number; value: T }>();
  /** `max`: values kept; the oldest leaves first. */
  constructor(private max = Infinity) {}

  /** The kept value, this request's own pending load, or a new load. `ttl`: ms to keep what arrived. */
  get(key: string, load: () => Promise<T>, ttl: (value: T) => number): Promise<T> {
    const kept = this.#kept.get(key);
    if (kept && kept.until > Date.now()) return Promise.resolve(kept.value);
    const request = pending.getStore();
    let mine = request?.get(this);
    const going = mine?.get(key) as Promise<T> | undefined;
    if (going) return going;
    const p = load().then((value) => {
      this.#kept.delete(key);
      this.#kept.set(key, { until: Date.now() + ttl(value), value });
      while (this.#kept.size > this.max) this.#kept.delete(this.#kept.keys().next().value!);
      return value;
    });
    if (request) {
      if (!mine) request.set(this, (mine = new Map()));
      mine.set(key, p);
      // A failed load is forgotten, so the next caller asks again rather than inheriting the error.
      const forget = () => void mine!.delete(key);
      p.then(forget, forget);
    }
    return p;
  }
}
