import fs from 'fs';

describe('captureScreenshot', () => {
  afterEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('returns error when playwright is not installed', async () => {
    jest.doMock('playwright', () => {
      throw new Error('Cannot find module');
    });
    jest.resetModules();
    const { captureScreenshot: captureWithMock } = await import('../../src/zoe/screenshot');
    const result = await captureWithMock('http://example.com');
    expect(result.success).toBe(false);
    expect(result.error).toContain('Playwright is not installed');
  });

  it('captures screenshot with mocked playwright', async () => {
    const mockScreenshot = jest.fn().mockResolvedValue(undefined);
    const mockGoto = jest.fn().mockResolvedValue(undefined);
    const mockSetViewportSize = jest.fn().mockResolvedValue(undefined);
    const mockWaitForSelector = jest.fn().mockResolvedValue(undefined);
    const mockNewPage = jest.fn().mockResolvedValue({
      setViewportSize: mockSetViewportSize,
      goto: mockGoto,
      waitForSelector: mockWaitForSelector,
      screenshot: mockScreenshot,
    });
    const mockClose = jest.fn().mockResolvedValue(undefined);
    const mockLaunch = jest.fn().mockResolvedValue({
      newPage: mockNewPage,
      close: mockClose,
    });

    jest.doMock('playwright', () => ({
      chromium: { launch: mockLaunch },
    }));

    // Re-import to pick up the mock
    jest.resetModules();
    const { captureScreenshot: captureWithMock } = await import('../../src/zoe/screenshot');

    const result = await captureWithMock('http://example.com', {
      outputPath: '/tmp/test-zoe-screenshot.png',
      width: 1920,
      height: 1080,
      waitForSelector: '#app',
    });

    expect(result.success).toBe(true);
    expect(result.path).toBe('/tmp/test-zoe-screenshot.png');
    expect(mockLaunch).toHaveBeenCalledWith({ headless: true });
    expect(mockSetViewportSize).toHaveBeenCalledWith({ width: 1920, height: 1080 });
    expect(mockGoto).toHaveBeenCalledWith('http://example.com', {
      waitUntil: 'networkidle',
      timeout: 30000,
    });
    expect(mockWaitForSelector).toHaveBeenCalledWith('#app', { timeout: 10000 });
    expect(mockScreenshot).toHaveBeenCalledWith({
      path: '/tmp/test-zoe-screenshot.png',
      fullPage: false,
    });
    expect(mockClose).toHaveBeenCalled();
  });

  it('returns error when browser launch fails', async () => {
    const mockLaunch = jest.fn().mockRejectedValue(new Error('launch failed'));

    jest.doMock('playwright', () => ({
      chromium: { launch: mockLaunch },
    }));

    jest.resetModules();
    const { captureScreenshot: captureWithMock } = await import('../../src/zoe/screenshot');

    const result = await captureWithMock('http://example.com', {
      outputPath: '/tmp/test-error.png',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('launch failed');
  });

  it('creates output directory if it does not exist', async () => {
    const mockScreenshot = jest.fn().mockResolvedValue(undefined);
    const mockNewPage = jest.fn().mockResolvedValue({
      setViewportSize: jest.fn().mockResolvedValue(undefined),
      goto: jest.fn().mockResolvedValue(undefined),
      screenshot: mockScreenshot,
    });
    const mockLaunch = jest.fn().mockResolvedValue({
      newPage: mockNewPage,
      close: jest.fn().mockResolvedValue(undefined),
    });

    jest.doMock('playwright', () => ({
      chromium: { launch: mockLaunch },
    }));

    jest.resetModules();
    const { captureScreenshot: captureWithMock } = await import('../../src/zoe/screenshot');

    const dir = '/tmp/zoe-screenshots-deep/nested';
    const file = `${dir}/out.png`;

    // Clean up if exists from a previous run
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true });
    }

    const result = await captureWithMock('http://example.com', {
      outputPath: file,
    });

    expect(result.success).toBe(true);
    expect(fs.existsSync(dir)).toBe(true);

    // Clean up
    fs.rmSync(dir, { recursive: true });
  });
});
