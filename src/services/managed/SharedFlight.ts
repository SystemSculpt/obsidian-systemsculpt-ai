type Flight = {
  readonly controller: AbortController;
  promise: Promise<unknown>;
  waiters: number;
  pinned: boolean;
};

function abortError(): DOMException {
  return new DOMException("The shared request was cancelled.", "AbortError");
}

export class SharedFlight {
  private readonly flights = new Map<string, Flight>();

  run<T>(key: string, start: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const started = (async () => start(controller.signal))();
      const created: Flight = { controller, promise: started, waiters: 0, pinned: false };
      created.promise = started.finally(() => {
        if (this.flights.get(key) === created) this.flights.delete(key);
      });
      created.promise.catch(() => undefined);
      this.flights.set(key, created);
      flight = created;
    }

    const joined = flight;
    joined.waiters += 1;
    if (!signal) {
      joined.pinned = true;
      return joined.promise as Promise<T>;
    }
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = (): void => {
        joined.waiters -= 1;
        if (joined.waiters === 0 && !joined.pinned) {
          if (this.flights.get(key) === joined) this.flights.delete(key);
          joined.controller.abort();
        }
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return Promise.race([joined.promise as Promise<T>, aborted])
      .finally(() => signal.removeEventListener("abort", onAbort));
  }
}
