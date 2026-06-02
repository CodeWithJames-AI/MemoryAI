import fs from 'fs';
import path from 'path';

export interface ScreenshotOptions {
  width?: number;
  height?: number;
  fullPage?: boolean;
  outputPath?: string;
  waitForSelector?: string;
}

export interface ScreenshotResult {
  path: string;
  success: boolean;
  error?: string;
}

export async function captureScreenshot(
  url: string,
  options: ScreenshotOptions = {}
): Promise<ScreenshotResult> {
  const moduleName = 'playwright';
  let playwright: unknown = null;
  try {
    playwright = await import(moduleName);
  } catch {
    return {
      path: options.outputPath || '',
      success: false,
      error: 'Playwright is not installed. Run: npm install playwright && npx playwright install',
    };
  }

  const {
    width = 1280,
    height = 720,
    fullPage = false,
    outputPath,
    waitForSelector,
  } = options;

  const outPath = outputPath || `screenshot-${Date.now()}.png`;
  const resolvedPath = path.resolve(outPath);
  const dir = path.dirname(resolvedPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pw = playwright as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let browser: any;
  try {
    browser = await pw.chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setViewportSize({ width, height });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });

    if (waitForSelector) {
      await page.waitForSelector(waitForSelector, { timeout: 10000 });
    }

    await page.screenshot({ path: resolvedPath, fullPage });
    return { path: resolvedPath, success: true };
  } catch (err) {
    return {
      path: resolvedPath,
      success: false,
      error: (err as Error).message,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {
        // ignore close errors
      });
    }
  }
}
