import test from "node:test";
import assert from "node:assert/strict";
import {
  computeReconnectDelay,
  createRequestDeadline,
  RequestTimeoutError,
} from "./client-request";

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

test("a request deadline aborts with a timeout error", async () => {
  const deadline = createRequestDeadline(10);

  await waitForAbort(deadline.signal);

  assert.equal(deadline.signal.aborted, true);
  assert.equal(deadline.didTimeout(), true);
  assert.ok(deadline.signal.reason instanceof RequestTimeoutError);
  deadline.clear();
});

test("an external abort propagates without being marked as a timeout", async () => {
  const external = new AbortController();
  const deadline = createRequestDeadline(5_000, external.signal);

  external.abort();
  await waitForAbort(deadline.signal);

  assert.equal(deadline.signal.aborted, true);
  assert.equal(deadline.didTimeout(), false);
  deadline.clear();
});

test("an already-aborted external signal aborts immediately", () => {
  const external = new AbortController();
  external.abort();

  const deadline = createRequestDeadline(5_000, external.signal);

  assert.equal(deadline.signal.aborted, true);
  assert.equal(deadline.didTimeout(), false);
  deadline.clear();
});

test("clearing a deadline prevents the timeout from firing", async () => {
  const deadline = createRequestDeadline(10);

  deadline.clear();
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(deadline.signal.aborted, false);
});

test("reconnect delays grow exponentially and stop at the cap", () => {
  assert.equal(computeReconnectDelay(0), 2_000);
  assert.equal(computeReconnectDelay(1), 4_000);
  assert.equal(computeReconnectDelay(2), 8_000);
  assert.equal(computeReconnectDelay(3), 16_000);
  assert.equal(computeReconnectDelay(4), 30_000);
  assert.equal(computeReconnectDelay(10), 30_000);
  assert.equal(computeReconnectDelay(-1), 2_000);
});
