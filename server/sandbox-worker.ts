import { parentPort, workerData } from "node:worker_threads";
import { getQuickJS } from "quickjs-emscripten";

// Only the QuickJS guest parses the submitted script. No host callbacks,
// module loader, environment, filesystem or network bindings are installed.
async function run() {
  const module = await getQuickJS();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(8 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  let timedOut = false;
  const deadline = performance.now() + 250;
  runtime.setInterruptHandler(
    () => (timedOut ||= performance.now() >= deadline),
  );
  const vm = runtime.newContext();
  try {
    const input = vm.newString(workerData.input);
    vm.setProp(vm.global, "__input", input);
    input.dispose();
    const script =
      '"use strict"; JSON.stringify((function(input){\n' +
      workerData.code +
      "\n})(JSON.parse(__input)), (key,value)=>{if(value instanceof Promise)throw Error();return value;})";
    const result = vm.evalCode(script, "task.js", { type: "global" });
    if (result.error) {
      result.error.dispose();
      return { error: timedOut ? "sandbox_timeout" : "sandbox_error" };
    }
    try {
      if (timedOut) return { error: "sandbox_timeout" };
      if (vm.typeof(result.value) !== "string")
        return { error: "sandbox_error" };
      const text = vm.getString(result.value);
      if (Buffer.byteLength(text) > 8192) return { error: "tool_size" };
      return { text };
    } finally {
      result.value.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}
run().then(
  (r) => parentPort!.postMessage(r),
  () => parentPort!.postMessage({ error: "sandbox_error" }),
);
