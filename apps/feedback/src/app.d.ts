// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
import type { DurableObjectNamespace } from "@cloudflare/workers-types";

type RateLimit = { limit(options: { key: string }): Promise<{ success: boolean }> };
type SendEmail = {
	send(message: {
		to: string;
		from: { email: string; name: string };
		subject: string;
		text: string;
		html?: string;
		replyTo?: string;
	}): Promise<unknown>;
};

declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		interface Platform {
			env: {
				INSTALLATION: DurableObjectNamespace;
				SIGN_IN?: DurableObjectNamespace;
				REPLIES?: DurableObjectNamespace;
				CONVERSATIONS?: DurableObjectNamespace;
				INBOX?: DurableObjectNamespace;
				EMAIL?: SendEmail;
				AUTH_LIMITER?: RateLimit;
				FEEDBACK_LIMITER?: RateLimit;
				VIDEO_LIMITER?: RateLimit;
				WRITE_LIMITER?: RateLimit;
				READ_LIMITER?: RateLimit;
			};
		}
	}
}

export {};
