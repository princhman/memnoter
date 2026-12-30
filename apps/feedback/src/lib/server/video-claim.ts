// One video per feedback, also when two requests arrive together. A claim is
// held while uploading, renewed as bytes arrive and freed if the upload fails.
import { cloudflareStore } from "./store/backend";
import { step, type Claim, type Step } from "./video-claim-rules";

const local = new Map<string, Claim>();

async function run(issueId: string, action: Step, holder: string) {
  const store = cloudflareStore();
  if (store) {
    const response = await store.fetch("https://installation/video-claim", {
      method: "POST",
      body: JSON.stringify({ issueId, action, holder }),
    });
    if (!response.ok) throw new Error("Unable to reach the upload claim");
    return ((await response.json()) as { result: ReturnType<typeof step>["result"] }).result;
  }
  const { next, result } = step(local.get(issueId) ?? null, action, holder, Date.now());
  if (next) local.set(issueId, next);
  else local.delete(issueId);
  return result;
}

export const claimVideo = (issueId: string, holder: string) => run(issueId, "claim", holder);
export const renewVideo = (issueId: string, holder: string) => run(issueId, "renew", holder);
export const releaseVideo = (issueId: string, holder: string) => run(issueId, "release", holder);
export const finishVideo = (issueId: string, holder: string) => run(issueId, "finish", holder);
