import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const outDir = resolve(rootDir, 'assets/icons');

function findChromiumExecutable() {
  const cacheRoot = join(process.env.HOME || '', 'Library/Caches/ms-playwright');
  if (existsSync(cacheRoot)) {
    const dirs = readdirSync(cacheRoot)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      const candidates = [
        join(
          cacheRoot,
          d,
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
        ),
        join(cacheRoot, d, 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium'),
        join(cacheRoot, d, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
      ];
      for (const c of candidates) {
        if (existsSync(c)) return c;
      }
    }
  }
  return undefined;
}

async function renderSvgToPng(browser, svgText, size, outputPath) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  });
  await page.setContent(
    `<!doctype html>
    <html>
      <head>
        <style>
          html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; background: transparent; overflow: hidden; }
          svg { display: block; width: ${size}px; height: ${size}px; }
        </style>
      </head>
      <body>${svgText}</body>
    </html>`
  );
  await page.screenshot({
    path: outputPath,
    type: 'png',
    omitBackground: true,
    clip: { x: 0, y: 0, width: size, height: size },
  });
  await page.close();
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const storeSvg = await readFile(resolve(rootDir, 'assets/icon-128.svg'), 'utf8');
  const toolbarSvg = await readFile(resolve(rootDir, 'assets/icon-toolbar.svg'), 'utf8');

  const browser = await chromium.launch({
    executablePath: findChromiumExecutable(),
    headless: true,
    args: ['--no-sandbox'],
  });

  try {
    await renderSvgToPng(browser, storeSvg, 128, resolve(outDir, 'icon-128.png'));
    for (const size of [48, 32, 16]) {
      await renderSvgToPng(browser, toolbarSvg, size, resolve(outDir, `icon-${size}.png`));
    }
    console.log('✅ Rendered crisp PNG icons into assets/icons/');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
