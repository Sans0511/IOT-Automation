import test from "node:test";
import assert from "node:assert/strict";
import { fetchWithSessionRetry, restoreSessionOnce } from "./client-session";

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

async function withFetch(mock: FetchLike, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;

  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("fetchWithSessionRetry returns non-401 responses without refreshing", async () => {
  const calls: string[] = [];
  const response = new Response(null, { status: 200 });

  await withFetch(
    async (input) => {
      calls.push(String(input));
      return response;
    },
    async () => {
      const result = await fetchWithSessionRetry("/api/ai/chat", {
        method: "POST",
      });

      assert.equal(result, response);
    },
  );

  assert.deepEqual(calls, ["/api/ai/chat"]);
});

test("fetchWithSessionRetry refreshes once and retries the original request", async () => {
  let mainCalls = 0;
  let refreshCalls = 0;

  await withFetch(
    async (input) => {
      if (String(input) === "/api/auth/refresh") {
        refreshCalls += 1;
        return new Response(null, { status: 200 });
      }

      mainCalls += 1;
      return mainCalls === 1
        ? new Response(null, { status: 401 })
        : new Response("ok", { status: 200 });
    },
    async () => {
      const result = await fetchWithSessionRetry("/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ message: "hello" }),
      });

      assert.equal(result.status, 200);
      assert.equal(await result.text(), "ok");
    },
  );

  assert.equal(mainCalls, 2);
  assert.equal(refreshCalls, 1);
});

test("fetchWithSessionRetry keeps the 401 when refreshing fails", async () => {
  let mainCalls = 0;
  let refreshCalls = 0;

  await withFetch(
    async (input) => {
      if (String(input) === "/api/auth/refresh") {
        refreshCalls += 1;
        return new Response(null, { status: 401 });
      }

      mainCalls += 1;
      return new Response(null, { status: 401 });
    },
    async () => {
      const result = await fetchWithSessionRetry("/api/ai/chat");

      assert.equal(result.status, 401);
    },
  );

  assert.equal(mainCalls, 1);
  assert.equal(refreshCalls, 1);
});

test("concurrent 401s share a single refresh request", async () => {
  let mainCalls = 0;
  let refreshCalls = 0;

  await withFetch(
    async (input) => {
      if (String(input) === "/api/auth/refresh") {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(null, { status: 200 });
      }

      mainCalls += 1;

      // Every main request fails once before the shared refresh completes.
      return mainCalls <= 2
        ? new Response(null, { status: 401 })
        : new Response("ok", { status: 200 });
    },
    async () => {
      const [first, second] = await Promise.all([
        fetchWithSessionRetry("/api/first"),
        fetchWithSessionRetry("/api/second"),
      ]);

      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
    },
  );

  assert.equal(mainCalls, 4);
  assert.equal(refreshCalls, 1);
});

test("restoreSessionOnce attempts one silent refresh per page load", async () => {
  let refreshCalls = 0;

  await withFetch(
    async (input) => {
      if (String(input) === "/api/auth/refresh") {
        refreshCalls += 1;
        return new Response(null, { status: 200 });
      }

      return new Response(null, { status: 404 });
    },
    async () => {
      const first = await restoreSessionOnce();
      const second = await restoreSessionOnce();

      assert.equal(first, true);
      assert.equal(second, false);
    },
  );

  assert.equal(refreshCalls, 1);
});
