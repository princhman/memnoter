import { serve } from "./server";
import { receiveEmail } from "./lib/server/replies/worker";
import html from "../dist/index.html";

export { Conversation } from "./lib/server/replies/conversation";
export { Inbox } from "./lib/server/conversations/store";
export { InstallationStore } from "./lib/server/store/installation";
export { SignInStore } from "./lib/server/auth/sign-in-store";
export { ReplyJob } from "./lib/server/replies/reply-job";

export default {
  fetch: (request: Request, env: App.Platform["env"]) => serve(request, html, { env }),
  email: receiveEmail,
};
