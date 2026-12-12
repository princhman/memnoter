// PROOF_DIR=<dir>: every browser page a test opens records a video into <dir>.
// For showing a fix to the user (upload, then delete); never commit the videos.
import { mkdirSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { installTestBridge } from './browser.mjs';
import { exportProofVideo } from './proof-media.mjs';
import { rm } from 'node:fs/promises';

const dir = process.env.PROOF_DIR;
if (dir) {
  mkdirSync(dir, { recursive: true });
  const record = options => ({ ...options, recordVideo: { dir, size: options?.viewport ?? { width: 1280, height: 800 }, ...options?.recordVideo } });
  for (const type of [chromium, webkit]) {
    const launch = type.launch.bind(type);
    type.launch = async options => {
      const browser = await launch(options);
      const contexts = new Set();
      const pending = new Set();
      const mark = async context => {
        if (contexts.has(context)) return;
        contexts.add(context);
        const videos = new Set();
        let invalidEntry;
        let approvedEntry = false;
        for (const page of context.pages()) if (page.video()) videos.add(page.video());
        context.on('page', page => { if (page.video()) videos.add(page.video()); });
        await context.addInitScript(installTestBridge);
        await context.route('**/*', async route => {
          const request = route.request();
          if (!request.isNavigationRequest() || request.frame().parentFrame()) return route.continue();
          const response = await route.fetch();
          const html = await response.text();
          if (!/<script\b[^>]*\bsrc=["']\/src\/main\.tsx(?:\?[^"']*)?["']/.test(html)) {
            invalidEntry = new Error(`Proof must use the app entry page: ${request.url()}`);
            return route.abort();
          }
          approvedEntry = true;
          return route.fulfill({ response });
        });
        let finalized;
        const finalize = () => finalized ??= (async () => {
          try {
            if (videos.size && !approvedEntry) invalidEntry ??= new Error('Proof must navigate through the app entry page');
            for (const video of videos) {
              const path = await video.path();
              if (invalidEntry) await rm(path, { force: true });
              else await exportProofVideo(path);
            }
            if (invalidEntry) throw invalidEntry;
          } finally { pending.delete(finalize); contexts.delete(context); }
        })();
        pending.add(finalize);
        const close = context.close.bind(context);
        context.close = async (...args) => { await close(...args); await finalize(); };
      };
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async options => { const context = await newContext(record(options)); await mark(context); return context; };
      const newPage = browser.newPage.bind(browser);
      browser.newPage = async options => { const page = await newPage(record(options)); await mark(page.context()); return page; };
      const close = browser.close.bind(browser);
      let closing;
      browser.close = (...args) => closing ??= (async () => {
        const results = await Promise.allSettled([...contexts].map(context => context.close()));
        await close(...args);
        await Promise.all([...pending].map(finalize => finalize()));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      })();
      return browser;
    };
  }
}
