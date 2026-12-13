import { Toaster } from "@/components/ui/sonner";
import { publishDirtyDocuments } from "./lib/documents";
import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider, createHashHistory, createRouter } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { routeTree } from "./routeTree.gen";
import { checkForUpdates } from "./lib/updater";
import { listenToMenu } from "./lib/app-events";
import { startWindowEvents } from "./lib/desktop-windows";
import { queryClient } from "./lib/query-client";
import { fitToVisibleViewport } from "./lib/platform";
import { isWebHost } from "./lib/backend";
import { startWebCore } from "./lib/web-core/client";
import { startWebFiles } from "./lib/web-core/files";
import { saveQueue, saveStatusStore } from "./lib/saves";
import { Button } from "./components/ui/button";
import "./App.css";
import "katex/dist/katex.min.css";

import "./editor-host/theme";

fitToVisibleViewport();
void checkForUpdates();
listenToMenu();

function createAppRouter() { return createRouter({ routeTree, history: isWebHost() ? createHashHistory() : undefined }); }
declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

// A browser can close or reload without the native shell's save handshake.
function protectPendingWebNotes() {
  const unload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
    void saveQueue.flush();
  };
  saveStatusStore.subscribe(({ pending }) => {
    if (pending) window.addEventListener("beforeunload", unload);
    else window.removeEventListener("beforeunload", unload);
  });
}

async function start() {
  if (isWebHost()) {
    const [{ preview }] = await Promise.all([
      startWebCore(),
      startWebFiles().catch(error => console.error("Could not start browser files:", error)),
    ]);
    if (preview) console.warn("Memnoter is running with its offline development core. Preview data is kept in a separate browser database.");
    protectPendingWebNotes();
  } else {
    await startWindowEvents().catch(error => console.error("Could not start desktop window events:", error));
  }
  void publishDirtyDocuments().catch(error => console.error("Could not publish pending documents:", error));
  const router = createAppRouter();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <Toaster />
        <RouterProvider router={router} />
      </QueryClientProvider>
    </React.StrictMode>,
  );
}

void start().catch((error: unknown) => {
  console.error("Could not start Memnoter:", error);
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <main className="mx-auto flex max-w-md flex-col items-start gap-4 px-4 py-12" role="alert">
      <h1 className="text-lg font-semibold">Could not open Memnoter</h1>
      <p className="text-sm text-muted-foreground">{error instanceof Error ? error.message : String(error)}</p>
      <Button onClick={() => window.location.reload()}>Reload</Button>
    </main>,
  );
});
