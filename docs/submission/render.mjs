// Renders slides.html to 1920x1080 PNGs and screenshots the live site. Run from repo root:
//   node docs/submission/render.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // globally installed
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto("file://" + path.join(here, "slides.html"), { waitUntil: "networkidle" });
for (let i = 1; i <= 6; i++) await p.locator(`#s${i}`).screenshot({ path: path.join(here, `slide-${i}.png`) });
const site = process.env.SITE ?? "https://latent-demo.netlify.app/";
const s = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.2 });
await s.goto(site, { waitUntil: "networkidle" });
await s.waitForFunction(() => !/loading|reading/i.test(document.querySelector("#lstatus")?.textContent ?? ""), null, { timeout: 30000 }).catch(() => {});
await s.waitForTimeout(1500);
await s.screenshot({ path: path.join(here, "site-hero.png") });
for (const id of ["live", "guardian"]) {
  await s.locator("#" + id).scrollIntoViewIfNeeded();
  await s.waitForTimeout(500);
  await s.locator("#" + id).screenshot({ path: path.join(here, `site-${id}.png`) });
}
await b.close();
