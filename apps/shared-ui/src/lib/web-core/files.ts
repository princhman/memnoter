// The marketing demo build replaces "web-core/client" by this path.
import { readWebFile } from "../web-core/client";
import { appFilePath } from "./protocol";

function appUrl(path: string) {
  return new URL(`${import.meta.env.BASE_URL}${path}`, document.baseURI);
}

export function webFileUrl(path: string) {
  const relative = appFilePath(path);
  return appUrl(`__memnoter_files/${relative.split("/").map(encodeURIComponent).join("/")}`).href;
}

let starting: Promise<void> | undefined;

export function startWebFiles() {
  return starting ??= registerWebFiles();
}

async function registerWebFiles() {
  const serviceWorker = navigator.serviceWorker;
  if (!serviceWorker) throw new Error("Browser files require HTTPS or localhost.");
  const script = appUrl("memnoter-files.js");
  serviceWorker.addEventListener("message", (event: MessageEvent<{ type?: string; path?: string }>) => {
    const reply = event.ports[0];
    const path = event.data?.path;
    if (!reply || event.data?.type !== "memnoter-file" || typeof path !== "string"
      || !(event.source instanceof ServiceWorker) || event.source.scriptURL !== script.href) return;
    void Promise.resolve().then(() => readWebFile(appFilePath(path))).then(bytes => {
      reply.postMessage(bytes, [bytes.buffer]);
    }, () => reply.postMessage(null)).finally(() => reply.close());
  });
  await serviceWorker.register(script);
  if (serviceWorker.controller?.scriptURL === script.href) return;
  // The first navigation is uncontrolled until the new worker claims it.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      serviceWorker.removeEventListener("controllerchange", onControl);
      reject(new Error("Could not start the browser file service."));
    }, 5000);
    function onControl() {
      if (serviceWorker.controller?.scriptURL !== script.href) return;
      clearTimeout(timer);
      serviceWorker.removeEventListener("controllerchange", onControl);
      resolve();
    }
    serviceWorker.addEventListener("controllerchange", onControl);
    onControl();
  });
}
