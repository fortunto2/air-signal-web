/**
 * What an isolate may share between requests: finished values, never pending promises.
 *
 * A Worker ties a fetch to the request that started it. When that request answers and ends, a fetch
 * it did not wait for is dropped, and a second request awaiting the same promise can never get it: on
 * 25 Dec 2026 a plan for Fresno left three AirNow files loading, and the next place in that isolate
 * was told "the forecast service did not answer". So a caller that finds its key being loaded does
 * not await that load: it looks for the finished value on its own timer, which keeps a burst of cold
 * renders to one download. The loading request marks the time while it lives; when the marks stop,
 * the next caller loads the key itself.
 */
const LOOK_MS = 20;
const MARK_MS = 100;
/** No mark for this long: the loading request has ended or was cut off. */
const GONE_MS = 500;
/** A load this old is stuck, alive or not: upstream fetches give up after 8 s, a store may not. */
const STUCK_MS = 10_000;

export class Shared<T> {
  #kept = new Map<string, { until: number; value: T }>();
  /** Loads under way, and when each was last seen alive. */
  #loading = new Map<string, { started: number; marked: number }>();
  /** `max`: values kept; the oldest leaves first. */
  constructor(private max = Infinity) {}

  /** The kept value, or a new load when nobody is loading it. `ttl`: ms to keep what arrived. */
  async get(key: string, load: () => Promise<T>, ttl: (value: T) => number): Promise<T> {
    // A failed load leaves nothing kept, so the next caller asks again rather than inheriting the error.
    while (!this.#valid(key) && this.#busy(key)) await new Promise((r) => setTimeout(r, LOOK_MS));
    const kept = this.#valid(key);
    return kept ? kept.value : this.#load(key, load, ttl);
  }

  #valid(key: string) {
    const kept = this.#kept.get(key);
    return kept && kept.until > Date.now() ? kept : undefined;
  }

  #busy(key: string) {
    const load = this.#loading.get(key);
    return load !== undefined && Date.now() - load.marked < GONE_MS && Date.now() - load.started < STUCK_MS;
  }

  async #load(key: string, load: () => Promise<T>, ttl: (value: T) => number): Promise<T> {
    for (const k of this.#loading.keys()) if (!this.#busy(k)) this.#loading.delete(k);
    const me = { started: Date.now(), marked: Date.now() };
    this.#loading.set(key, me);
    const marks = setInterval(() => void (me.marked = Date.now()), MARK_MS);
    try {
      const value = await load();
      // A load that was given up on does not push out the value of the one that took its place.
      if (this.#loading.get(key) === me || !this.#valid(key)) {
        this.#kept.delete(key);
        this.#kept.set(key, { until: Date.now() + ttl(value), value });
        while (this.#kept.size > this.max) this.#kept.delete(this.#kept.keys().next().value!);
      }
      return value;
    } finally {
      clearInterval(marks);
      if (this.#loading.get(key) === me) this.#loading.delete(key);
    }
  }
}
