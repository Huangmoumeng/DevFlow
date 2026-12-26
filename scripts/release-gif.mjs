// Record the running app underneath a caption strip when --record is requested.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";

export async function recorder(page, dir, url, version) {
  const height = 68;
  await page.setViewportSize({ width: 1360, height: 840 + height });
  await page.route(url + "/walkthrough", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="zh"><style>
      body{margin:0;font:18px system-ui;background:#131b34;color:white}
      header{height:64px;display:flex;align-items:center;gap:22px;padding:0 30px}
      b{color:#93e5cf;letter-spacing:1px} strong{font-size:25px}
      small{margin-left:auto;color:#ccdaff;font-size:17px}
      i{display:block;background:#6cdbbc;height:4px}
      iframe{display:block;width:100%;height:840px;border:0;background:white}
      div{position:absolute;pointer-events:none;border:3px solid #6346ec;border-radius:11px;box-shadow:0 0 0 5px #ae98ff55}
    </style><header><b>DevFlow　v${version}</b><span></span><strong></strong><small>本地演示　/　模拟模型与用量</small></header>
    <i></i><iframe src="/"></iframe><div hidden></div></html>`,
    }),
  );
  await page.goto(url + "/walkthrough");
  const ui = page.frameLocator("iframe");
  const fps = 5;
  let frames = 0;
  return {
    ui,
    async waitForCalls(calls, n) {
      for (let i = 0; i < 200 && calls.length < n; i++)
        await page.waitForTimeout(50);
      assert.equal(calls.length, n);
    },
    async shot(duration, title, target) {
      if (target) await target.hover();
      await page.waitForTimeout(180);
      const box = await target?.boundingBox();
      await page.evaluate(
        ({ box, title }) => {
          document.querySelector("strong").textContent = title;
          const ring = document.querySelector("div");
          ring.hidden = !box;
          if (box)
            Object.assign(ring.style, {
              left: box.x - 6 + "px",
              top: box.y - 6 + "px",
              width: box.width + 6 + "px",
              height: box.height + 6 + "px",
            });
        },
        { box, title },
      );
      for (let i = 0; i < duration * fps; i++) {
        await page.evaluate(
          ({ time, progress }) => {
            document.querySelector("span").textContent =
              "00:" + String(Math.floor(time)).padStart(2, "0");
            document.querySelector("i").style.width = progress + "%";
          },
          { time: frames / fps, progress: (100 * (frames + 1)) / (40 * fps) },
        );
        await page.screenshot({
          path: join(dir, frames++ + ".png"),
          caret: "hide",
        });
      }
    },
    async finish() {
      assert.equal(frames, 40 * fps);
      const file = "devflow-demo.gif";
      const source = [
        "-loglevel",
        "error",
        "-framerate",
        String(fps),
        "-i",
        "%d.png",
      ];
      const scale = "scale=1120:-2:flags=lanczos";
      execFileSync(
        "ffmpeg",
        [...source, "-vf", scale + ",palettegen", "palette.png"],
        { cwd: dir },
      );
      execFileSync(
        "ffmpeg",
        [
          ...source,
          "-i",
          "palette.png",
          "-filter_complex",
          "[0:v]" + scale + "[a];[a][1:v]paletteuse=dither=bayer:bayer_scale=4",
          "-loop",
          "0",
          file,
        ],
        { cwd: dir },
      );
      const length = execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "csv=p=0",
          file,
        ],
        { cwd: dir },
      );
      assert.equal(Number(length.toString()), 40);
      await copyFile(
        join(dir, file),
        new URL("../docs/" + file, import.meta.url),
      );
    },
  };
}
