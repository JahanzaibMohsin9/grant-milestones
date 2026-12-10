// Screens of the web app for the demo video, read live from preprod.
//
//   npm i --no-save puppeteer-core          (in docs/video)
//   just frontend                           (another terminal: http://localhost:5173)
//   node docs/video/capture.mjs [url]
//
// Drives an installed Chrome or Edge (CHROME_PATH to choose) at 1600x900,
// scale 1.2, so each PNG in out/frames is 1920x1080.

import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out", "frames");
mkdirSync(out, { recursive: true });
const url = process.argv[2] ?? "http://localhost:5173";
const browserPath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => p && existsSync(p));

// The demo grants (off-chain/deployments/preprod.json, README "Live runs").
const DAO_GRANT = "7d1302";
const GRANTEE = "addr_test1qrmugvhdt6ftalus333559lpgdzfkyammh4zf52el68g7ay6h5ep46cml26hpm26830s7c9rq434zfdm20a46kq0pnlskg6sdh";

const browser = await puppeteer.launch({
  executablePath: browserPath,
  headless: true,
  defaultViewport: { width: 1600, height: 900, deviceScaleFactor: 1.2 },
});
const page = await browser.newPage();
const shot = async (name) => {
  await new Promise((r) => setTimeout(r, 600));
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`${name}.png`);
};
const clickText = (selector, text) =>
  page.evaluate(
    (selector, text) => {
      const el = [...document.querySelectorAll(selector)].find((e) => e.textContent?.includes(text));
      if (!el) throw new Error(`no ${selector} with "${text}"`);
      el.scrollIntoView({ block: "center" });
      el.click();
    },
    selector,
    text,
  );

await page.goto(url, { waitUntil: "networkidle2" });
// The dashboard reads every grant's history: give a rate-limited API time.
await page.waitForFunction(() => document.body.innerText.includes("Every grant"), { timeout: 240_000 });
await page.evaluate(() => window.scrollTo(0, 0));
await shot("dashboard");

await clickText("tr", DAO_GRANT);
await page.waitForFunction(() => document.body.innerText.includes("Evidence submitted"));
await page.evaluate(() => {
  const row = [...document.querySelectorAll("ol.timeline")][0];
  row?.closest("tr")?.scrollIntoView({ block: "center" });
});
await shot("history");

await clickText("button", "Fund a grant");
await page.waitForSelector("select");
await page.evaluate(() => {
  const select = document.querySelector("select");
  const option = [...select.options].find((o) => o.text.startsWith("tUSD"));
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(select, option.value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.type('input[placeholder="addr_test1…"]', GRANTEE);
await page.evaluate(() => window.scrollTo(0, 0));
await shot("fund");

await clickText("button", "Open grants");
await page.waitForSelector(".card.grant", { timeout: 120_000 });
await page.evaluate(() => window.scrollTo(0, 0));
await shot("grants");

await browser.close();
