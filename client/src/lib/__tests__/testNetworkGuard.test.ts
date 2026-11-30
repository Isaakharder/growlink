import { describe, expect, it } from "vitest";

// Client tests run with fake local backend addresses and refuse real ones.
describe("client test network guard", () => {
  it("replaces the Supabase project and API from client/.env with local addresses", () => {
    expect(import.meta.env.VITE_SUPABASE_URL).toBe("http://127.0.0.1:54321");
    expect(import.meta.env.VITE_SUPABASE_ANON_KEY).toBe("test-anon-key");
    expect(import.meta.env.VITE_API_BASE_URL).toBe("http://127.0.0.1:4999");
  });

  it("refuses requests to production hosts before sending them", async () => {
    await expect(fetch("https://revkaepkvgfeumtykibq.supabase.co/rest/v1/organizations")).rejects.toThrow(
      /Refusing network request to revkaepkvgfeumtykibq\.supabase\.co/
    );
    await expect(fetch(new URL("https://example.com/api"))).rejects.toThrow(/Refusing/);
  });

  it("the app's Supabase client is built against the local test address", async () => {
    const requested: string[] = [];
    const guarded = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      requested.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return guarded(input, init);
    }) as typeof fetch;
    try {
      const { supabase } = await import("../supabase");
      const { error } = await supabase.from("organizations").select("id").limit(1);
      expect(error).toBeTruthy();
    } finally {
      globalThis.fetch = guarded;
    }
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((url) => url.startsWith("http://127.0.0.1:54321/"))).toBe(true);
  });
});
