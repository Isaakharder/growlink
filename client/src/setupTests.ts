import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// vitest.config.ts doesn't enable `test.globals`, so @testing-library/react's
// own auto-cleanup registration (which relies on detecting a global
// afterEach) doesn't fire — without this, each test's rendered DOM would
// pile up across tests within the same file.
afterEach(() => {
  cleanup();
});

// Automated tests must never reach a real backend or database: a request to
// anything but a local address is refused before it is sent. Tests that mock
// fetch themselves (vi.stubGlobal / vi.spyOn) replace this as before.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const passThroughFetch = globalThis.fetch;
if (passThroughFetch) {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let host = "";
    try {
      host = new URL(target, "http://localhost").hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (!LOCAL_HOSTS.has(host)) {
      return Promise.reject(new Error(`Refusing network request to ${host || target} from a client test.`));
    }
    return passThroughFetch(input, init);
  }) as typeof fetch;
}
