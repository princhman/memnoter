import { recoverOnboardingModule } from "./lib/onboarding";
import { Toaster } from "@/components/ui/sonner";
import { publishDirtyDocuments } from "./lib/documents";
import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { routeTree } from "./routeTree.gen";
import { checkForUpdates } from "./lib/updater";
import { listenToMenu } from "./lib/app-events";
import { startWindowEvents } from "./lib/desktop-windows";
import { queryClient } from "./lib/query-client";
import { fitToVisibleViewport } from "./lib/platform";
import { preloadNoteFontsWhenIdle } from "./lib/preload-fonts";
import "./App.css";
import "katex/dist/katex.min.css";

import "./editor-host/theme";

fitToVisibleViewport();
void checkForUpdates();
listenToMenu();

function createAppRouter() { return createRouter({ routeTree }); }
declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

void startWindowEvents()
  .catch(error => console.error("Could not start desktop window events:", error))
  .then(recoverOnboardingModule)
  .catch(error => console.error("Could not clean up the interrupted tour:", error))
  .then(() => {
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
    preloadNoteFontsWhenIdle();
  });
