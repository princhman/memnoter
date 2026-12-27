import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { browserHarness } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);
let server, browser;
before(async () => {
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  browser = await webkit.launch();
});
after(async () => { await browser?.close(); await server?.close(); });

async function openImage(page) {
  await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/images.html`);
  await page.waitForFunction(() => !!window.editor);
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 400; canvas.height = 200;
    const src = canvas.toDataURL();
    editor.commands.setContent({ type: "doc", content: [
      { type: "image", attrs: { src, fileId: "original", width: 200, height: 100 } },
      ...Array.from({ length: 60 }, (_, i) => ({ type: "paragraph", content: [{ type: "text", text: "Paragraph " + i }] })),
    ] });
  });
  await page.waitForFunction(() => document.querySelector(".note-image-host img")?.naturalWidth > 0);
  return page.locator(".note-image-host img").first();
}

test("holding at the edge keeps scrolling and an intervening deletion invalidates the drop", async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const image = await openImage(page);
  const host = await page.evaluate(() => {
    const host = editor.view.dom.parentElement;
    host.classList.add("app-scroll-container");
    Object.assign(host.style, { height: "340px", overflow: "auto" });
    host.scrollTop = 0;
    return host.getBoundingClientRect().bottom;
  });
  const box = await image.boundingBox();
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 50, host - 10);
  await page.waitForFunction(() => editor.view.dom.parentElement.scrollTop >= 150);
  await page.mouse.move(box.x + 50, host - 90);
  await page.locator(".note-image-drop-indicator").waitFor();
  // The incoming change leaves the source mounted but removes the destination.
  const shortened = await page.evaluate(() => {
    editor.view.dispatch(editor.state.tr.delete(1, editor.state.doc.content.size - editor.state.doc.lastChild.nodeSize));
    return editor.getJSON();
  });
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), shortened);
  assert.deepEqual(errors, []);
  assert.equal(await page.locator(".note-image-drop-indicator").count(), 0);
});

test("cropping warns before flattening, locks dismissal while saving and retries in place", async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => {
    window.uploads = 0;
    window.imageTestFiles = {
      files: new Map(),
      readImage: async () => (await fetch("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")).blob(),
      saveImage: async () => {
        if (++window.uploads === 1) await new Promise((_, reject) => {
          window.failCrop = () => reject(new Error("Offline"));
        });
        return { id: "cropped", path: "", file_type: "image/png" };
      },
    };
  });
  const image = await openImage(page);
  await image.click();
  await page.getByRole("button", { name: "Image actions" }).click();
  await page.getByRole("menuitem", { name: "Crop", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Crop image" });
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  const edge = await dialog.locator(".image-crop-handle-e").boundingBox();
  await page.mouse.move(edge.x + 5, edge.y + 10);
  await page.mouse.down();
  await page.mouse.move(edge.x - 80, edge.y + 10);
  await page.mouse.up();
  await dialog.getByRole("button", { name: "Apply crop" }).click();
  const confirm = dialog.getByRole("button", { name: "Save still image" });
  await confirm.waitFor();
  assert.equal(await page.evaluate(() => window.uploads), 0);
  await confirm.click();
  await page.waitForFunction(() => !!window.failCrop);
  await page.keyboard.press("Escape");
  await page.mouse.click(2, 2);
  assert.ok(await dialog.isVisible());
  await page.evaluate(() => window.failCrop());
  await dialog.getByText("Offline", { exact: true }).waitFor();
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => editor.state.doc.firstChild.attrs.fileId), "cropped");
  await page.evaluate(async () => (await import("/src/lib/write-lifecycle.ts")).flushAll());
});

test("description fields stay onscreen and save on blur for a narrow image", async t => {
  const page = await browser.newPage({ viewport: { width: 320, height: 560 } });
  t.after(() => page.close());
  const image = await openImage(page);
  await image.click();
  await page.evaluate(() => editor.commands.updateAttributes("image", { width: 90, height: 45 }));
  await page.getByRole("button", { name: "Image actions" }).click();
  await page.getByRole("menuitem", { name: "Alt text and title" }).click();
  const description = page.locator(".note-image-description");
  await description.waitFor();
  const box = await description.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320);
  await description.getByLabel("Alt text").fill("Calibration figure");
  await description.getByLabel("Title").click();
  await page.waitForFunction(() => editor.state.doc.firstChild.attrs.alt === "Calibration figure");
  await description.getByLabel("Title").fill("First reading");
  await page.getByText("Paragraph 6", { exact: true }).click();
  await page.waitForFunction(() => editor.state.doc.firstChild.attrs.title === "First reading");
  await description.waitFor({ state: "detached" });
});
