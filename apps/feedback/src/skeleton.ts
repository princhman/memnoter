// What a page looks like before its content is there. The server sends it ahead of
// the data, so it is plain HTML, and the page draws the same while it waits.
import { isConversationDetail, isConversations } from "./lib/utils/pages";

const bar = (size: string) => `<span class="block rounded bg-muted ${size}"></span>`;
const row = (width: string, end: string) =>
  `<div class="flex h-9 items-center justify-between">${bar(`h-3.5 ${width}`)}${bar(`h-3 ${end}`)}</div>`;

const board = [["w-3/5", "w-1/2", "w-2/5"], ["w-1/2", "w-3/5"]]
  .map((rows) => `<div class="flex flex-col gap-1"><div class="flex h-8 items-center">${bar("h-3 w-16")}</div><div>${rows.map((width) => row(width, "w-8")).join("")}</div></div>`)
  .join("");
const list = `<div class="flex flex-col gap-4">${["w-2/5", "w-1/2", "w-1/3"].map((width) => row(width, "w-24")).join("")}</div>`;
const thread = `<div class="flex flex-col gap-4"><div class="flex flex-col gap-1.5"><div class="flex h-4 items-center justify-between">${bar("h-3 w-32")}${bar("h-3 w-14")}</div><div class="flex h-6 items-center">${bar("h-3.5 w-3/5")}</div></div>${bar("h-20 rounded-lg")}</div>`;

/** Faded in a moment late, so a quick answer never flashes it. */
export const skeleton = (path: string) =>
  `<div role="status" aria-label="Loading" class="flex flex-col gap-8 animate-in fade-in duration-200 delay-100 fill-mode-both">${
    isConversationDetail(path) ? thread : isConversations(path) ? list : board
  }</div>`;

const heading = (path: string) =>
  `<h1 class="flex min-w-0 items-center gap-2 text-sm font-medium whitespace-nowrap sm:text-[15px]"><a href="/" class="flex items-center gap-2"><img src="/memnoter.png" alt="" width="20" height="20" class="rounded-[5px]">Memnoter<span class="-ml-1 max-[383px]:sr-only">feedback</span></a>${
    isConversations(path)
      ? '<span aria-hidden="true" class="font-normal text-muted-foreground">/</span><a href="/conversations" class="font-normal text-muted-foreground">Conversations</a>'
      : ""
  }</h1>`;

export const mainClass = (path: string) =>
  "mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-6 sm:px-6 sm:py-12" +
  (isConversationDetail(path) ? " h-dvh [@media(max-height:500px)]:gap-3 [@media(max-height:500px)]:py-3" : "");
export const shell = (path: string, brand: string) =>
  `<main class="${mainClass(path)}"><header class="flex min-h-11 items-center">${brand === "Memnoter" ? heading(path) : ""}</header>${skeleton(path)}</main>`;
