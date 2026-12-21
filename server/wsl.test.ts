import test from "node:test";
import assert from "node:assert/strict";
import { selectDistro } from "./wsl.ts";

test("WSL enumeration accepts UTF-16LE, skips managed instances and respects explicit selection", () => {
  const list = Buffer.from(
    "\ufeffdocker-desktop\r\nDebian\r\nUbuntu-24.04\r\n",
    "utf16le",
  );
  assert.equal(selectDistro(list), "Debian");
  assert.equal(selectDistro(list, "ubuntu-24.04"), "Ubuntu-24.04");
  assert.equal(selectDistro(Buffer.from("Dev Box\n")), "Dev Box");
});
test("missing WSL distribution never silently changes the requested environment", () => {
  for (const list of ["", "docker-desktop\n", "Debian\n"]) {
    assert.throws(
      () => selectDistro(Buffer.from(list), "missing"),
      /wsl --install -d Ubuntu/,
    );
  }
  assert.throws(() => selectDistro(Buffer.alloc(0)), /DEVFLOW_WSL_DISTRO/);
});
