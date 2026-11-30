import { chromium } from 'playwright-core';

export type PdfOptions = { readonly timeoutMs: number; readonly noSandbox: boolean; readonly chromiumPath: string | undefined };

/**
 * HTML to PDF with a locked-down browser: JavaScript off, the network off, and every request that is not an
 * inline `data:` image aborted. A document can therefore never make the renderer fetch anything, whatever it
 * contains (no request forgery against internal addresses, no local files).
 */
export const renderPdf = async (html: string, o: PdfOptions): Promise<Uint8Array> => {
  const browser = await chromium.launch({ ...(o.chromiumPath ? { executablePath: o.chromiumPath } : {}), args: o.noSandbox ? ['--no-sandbox'] : [] });
  try {
    const context = await browser.newContext({ offline: true, javaScriptEnabled: false, acceptDownloads: false, serviceWorkers: 'block' });
    await context.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: o.timeoutMs });
    return new Uint8Array(await page.pdf({ format: 'A4', printBackground: true, margin: { top: '16mm', bottom: '16mm', left: '14mm', right: '14mm' } }));
  } finally {
    await browser.close();
  }
};
