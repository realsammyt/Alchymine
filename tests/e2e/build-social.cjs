// One-off asset builder. No network or app server is involved.
const fs = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("@playwright/test");

const web = resolve(__dirname, "../../alchymine/web");
const file = (path) => fs.readFileSync(resolve(web, path)).toString("base64");
const source = fs.readFileSync(resolve(web, "src/components/purpose/PurposeUi.tsx"), "utf8");
const symbol = source.match(/<svg width="36"[\s\S]*?<\/svg>/);
if (!symbol) throw new Error("Update the public symbol before rendering the card.");
const mark = symbol[0].replaceAll("strokeWidth", "stroke-width").replaceAll("strokeDasharray", "stroke-dasharray");

async function build() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      javaScriptEnabled: false,
      offline: true,
    });
    await page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8"><style>
@font-face{font-family:Display;src:url(data:font/woff2;base64,${file("src/fonts/CormorantGaramond-Latin.woff2")}) format("woff2");font-weight:300 700}
@font-face{font-family:Script;src:url(data:font/woff2;base64,${file("src/fonts/CormorantGaramond-LatinItalic.woff2")}) format("woff2");font-weight:300 700}
body{margin:0;font-family:Display;background:#080f1c url(data:image/webp;base64,${file("public/purpose-path.webp")}) center center/cover no-repeat;color:#f8f1df}
main{height:630px;box-sizing:border-box;padding:62px 0 66px 72px;display:flex;flex-direction:column;justify-content:space-between}
header{display:flex;align-items:center;gap:12px;font-size:44px;color:#efd099;font-weight:500;letter-spacing:-.7px}svg{width:46px;height:46px}
h1{font-size:94px;font-weight:500;line-height:.98;letter-spacing:-3.7px;margin:0 0 38px}i{font-family:Script;font-style:normal;color:#f2c982}
</style><main><header>${mark} Alchymine</header><h1>Find a direction<br>that feels<br>like <i>yours.</i></h1></main></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: process.argv[2] || resolve(web, "public/share.png"),
      animations: "disabled",
    });
  } finally {
    await browser.close();
  }
}
build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
