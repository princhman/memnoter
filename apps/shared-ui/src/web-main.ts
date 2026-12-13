import { startWebCore } from "./lib/web-core/client";
import { startWebFiles } from "./lib/web-core/files";
import "./editor-host/theme";

// Start the database Worker while the app bundle loads. Main handles startup
// failures and reports them using the same promise.
void startWebCore().catch(() => {});
void startWebFiles().catch(() => {});
void import("./main");
