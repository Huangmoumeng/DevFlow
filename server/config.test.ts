import assert from "node:assert/strict";
import { test } from "node:test";
import { listenOptions } from "./config.ts";

test("listen options default to loopback and reject remote binds and invalid ports", () => {
  assert.deepEqual(listenOptions({}), {
    host: "127.0.0.1",
    hostname: "127.0.0.1",
    port: 4721,
  });
  assert.deepEqual(listenOptions({ HOST: "::1", PORT: "8100" }), {
    host: "::1",
    hostname: "[::1]",
    port: 8100,
  });
  assert.equal(listenOptions({ HOST: "localhost", PORT: "0" }).port, 0);
  for (const HOST of ["0.0.0.0", "::", "example.org"])
    assert.throws(() => listenOptions({ HOST }), /HOST/);
  for (const PORT of ["-1", "abc", "2.5", "65536"])
    assert.throws(() => listenOptions({ PORT }), /PORT/);
});
