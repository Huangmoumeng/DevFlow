import { test } from "node:test";
import assert from "node:assert/strict";
import { example, validateGraph } from "../shared/flow.ts";
import { execute } from "./engine.ts";

test("reject cycles, invalid and duplicate dependencies", () => {
  for (const source of ["n4", "n1", "n9"]) {
    assert.throws(() =>
      validateGraph({
        ...example,
        links: [...example.links, { source, target: "n2" }],
      }),
    );
  }
});
test("fan out and join pass only direct parent results", async () => {
  const events: string[] = [];
  await execute(
    example,
    async (step, task, inputs) => {
      assert.equal(task, example.task);
      if (step.id === "n4") assert.deepEqual(inputs, { n2: "n2", n3: "n3" });
      return step.id;
    },
    (event) => events.push(event.type + (event.id ?? "")),
    new AbortController().signal,
  );
  assert.ok(events.indexOf("startn4") > events.indexOf("donen3"));
  assert.equal(events.at(-1), "finish");
});
test("failure does not trigger downstream work", async () => {
  const started: string[] = [];
  await assert.rejects(
    execute(
      example,
      async () => {
        throw Error("fail");
      },
      (event) => started.push(event.id!),
      new AbortController().signal,
    ),
  );
  assert.deepEqual(started, ["n1"]);
});
