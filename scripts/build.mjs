import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdir, rm, copyFile, cp, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');

/**
 * Generates a crisp RGBA PNG icon with a rounded shield + tab-group layers motif
 * using pure Node.js zlib (zero native binary dependencies).
 */
function createPngBuffer(size) {
  const width = size;
  const height = size;
  const raw = Buffer.alloc((width * 4 + 1) * height);

  const rCorner = size * 0.22;
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const idx = rowStart + 1 + x * 4;

      // Rounded rectangle mask
      const dx = Math.max(0, Math.abs(x + 0.5 - cx) - (width / 2 - rCorner));
      const dy = Math.max(0, Math.abs(y + 0.5 - cy) - (height / 2 - rCorner));
      const dist = Math.hypot(dx, dy);

      if (dist > rCorner) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      const alpha = dist > rCorner - 1 ? Math.round((rCorner - dist) * 255) : 255;

      // Diagonal indigo-to-blue gradient background
      const t = (x + y) / (width + height);
      let R = Math.round(37 + t * 56);  // #2563EB -> #5D4AE6
      let G = Math.round(99 - t * 25);
      let B = Math.round(235 - t * 5);

      // Draw two stylized overlapping white/cyan tab-group pills
      const nx = x / size;
      const ny = y / size;

      // Top-left cyan pill (Group A)
      const inTopPill = nx >= 0.2 && nx <= 0.68 && ny >= 0.24 && ny <= 0.44;
      // Bottom-right white pill (Group B)
      const inBottomPill = nx >= 0.32 && nx <= 0.8 && ny >= 0.54 && ny <= 0.74;
      // Center isolation divider bar
      const inDivider = nx >= 0.22 && nx <= 0.78 && ny >= 0.47 && ny <= 0.51;

      if (inTopPill) {
        R = 125;
        G = 211;
        B = 252; // sky-300
      } else if (inBottomPill) {
        R = 255;
        G = 255;
        B = 255;
      } else if (inDivider) {
        R = 250;
        G = 204;
        B = 21; // amber-400 divider
      }

      raw[idx] = R;
      raw[idx + 1] = G;
      raw[idx + 2] = B;
      raw[idx + 3] = alpha;
    }
  }

  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function runBuild() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(resolve(distDir, 'icons'), { recursive: true });

  // 1. Build UI pages (Popup & Side Panel)
  await build({
    configFile: false,
    root: rootDir,
    base: './',
    plugins: [react()],
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      rollupOptions: {
        input: {
          popup: resolve(rootDir, 'popup.html'),
          sidepanel: resolve(rootDir, 'sidepanel.html'),
        },
        output: {
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  });

  // 2. Build Background Service Worker (single self-contained ES module)
  await build({
    configFile: false,
    root: rootDir,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: resolve(rootDir, 'src/background/index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Build Content Scripts (IIFE — required for MV3 content scripts & scripting injection)
  const contentEntries = [
    { entry: 'src/content/bridge.ts', out: 'content-bridge.js' },
    { entry: 'src/content/main-hook.ts', out: 'content-main-hook.js' },
  ];

  for (const item of contentEntries) {
    await build({
      configFile: false,
      root: rootDir,
      build: {
        outDir: distDir,
        emptyOutDir: false,
        sourcemap: false,
        lib: {
          entry: resolve(rootDir, item.entry),
          name: item.out.replace(/\W+/g, '_'),
          formats: ['iife'],
          fileName: () => item.out,
        },
        rollupOptions: {
          output: {
            inlineDynamicImports: true,
          },
        },
      },
    });
  }

  // 4. Copy manifest.json, _locales, and PNG icons
  await copyFile(resolve(rootDir, 'manifest.json'), resolve(distDir, 'manifest.json'));
  await cp(resolve(rootDir, '_locales'), resolve(distDir, '_locales'), {
    recursive: true,
  });
  for (const size of [16, 32, 48, 128]) {
    const srcIcon = resolve(rootDir, `assets/icons/icon-${size}.png`);
    const dstIcon = resolve(distDir, `icons/icon-${size}.png`);
    try {
      await copyFile(srcIcon, dstIcon);
    } catch {
      await writeFile(dstIcon, createPngBuffer(size));
    }
  }

  console.log('✅ Extension built successfully into dist/');
}

runBuild().catch((err) => {
  console.error('❌ Build failed:', err);
  process.exit(1);
});
