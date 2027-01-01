import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, Paperclip, X } from "lucide-react";
import { api, ApiError } from "./lib/utils/api";
import {
  date,
  onReturn,
  statusLabels,
  type Conversation,
  type SharedFile,
} from "./lib/utils/conversations";
import { apiPath, BOARD, keep, last, LIST, read, type List } from "./lib/utils/pages";
import { Button, Failure, Waiting } from "./ui";

function FileView({ file }: { file: SharedFile }) {
  const [broken, setBroken] = useState(false);
  const preview = useRef<HTMLDialogElement>(null);
  const image = !broken && /^image\/(png|jpeg|webp|gif)$/.test(file.type);
  const video = !broken && file.type.startsWith("video/");
  return (
    <div className="flex min-w-0 items-center gap-2">
      {image && (
        <>
          <button
            aria-label={"Preview " + file.name}
            className="h-28 rounded-lg bg-muted p-1"
            onClick={() => preview.current?.showModal()}
          >
            <img
              src={file.url}
              alt={file.name}
              className="size-full object-contain"
              onError={() => setBroken(true)}
            />
          </button>
          <dialog
            ref={preview}
            aria-label={file.name}
            className="m-auto max-w-[90vw] rounded-lg backdrop:bg-black/60"
            onClick={() => preview.current?.close()}
          >
            <img src={file.url} alt={file.name} className="max-h-[80dvh] object-contain" />
            <button
              className="absolute top-2 right-2 rounded-full bg-background p-1 text-foreground"
              aria-label="Close"
            >
              <X />
            </button>
          </dialog>
        </>
      )}
      {video && (
        <video
          controls
          playsInline
          preload="metadata"
          src={file.url}
          className="max-h-72 min-w-0 rounded-lg"
          onError={() => setBroken(true)}
        />
      )}
      <a
        href={file.url}
        download={file.name}
        aria-label={"Download " + file.name}
        className="flex min-w-0 items-center gap-2 p-2 text-sm text-muted-foreground"
      >
        <Download className="size-4 shrink-0" />
        {!image && !video && <span className="truncate">{file.name}</span>}
      </a>
    </div>
  );
}

type Props = { maxVideoMb: number; expired: () => void };
type Picked = { id: string; file: File; uploaded: boolean };
function Reply({ path, sent, expired, maxVideoMb }: Props & { path: string; sent: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ id: string; content: string } | null>(null);
  function add(files: File[]) {
    if (progress) return;
    if (files.length + picked.length > 5) return setError("Attach at most 5 files to a reply.");
    if (files.some((file) => file.size > (file.type.startsWith("video/") ? maxVideoMb : 20) * 1024 * 1024))
      return setError("Videos must be " + maxVideoMb + " MB or smaller, and other files 20 MB or smaller.");
    setError("");
    setPicked([...picked, ...files.map((file) => ({ id: crypto.randomUUID(), file, uploaded: false }))]);
  }
  async function send() {
    if (progress || (!text.trim() && !picked.length)) return;
    setError("");
    try {
      for (const [index, item] of picked.entries()) {
        if (item.uploaded) continue;
        setProgress("Uploading " + (index + 1) + " of " + picked.length + "…");
        const response = await fetch(path + "/files/" + item.id + "?name=" + encodeURIComponent(item.file.name), {
          method: "PUT",
          body: item.file,
        });
        if (!response.ok)
          throw new ApiError(
            response.status,
            (await response.json().catch(() => null))?.error ?? "Upload failed.",
          );
        item.uploaded = true;
      }
      setProgress("Sending…");
      const files = picked.map((item) => item.id);
      const content = JSON.stringify([text.trim(), files]);
      if (attempt.current?.content !== content) attempt.current = { id: crypto.randomUUID(), content };
      await api(path + "/replies", "POST", { id: attempt.current.id, text: text.trim(), files });
      attempt.current = null;
      setPicked([]);
      setText("");
      sent();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return expired();
      setError((e as Error).message);
      // A file the server no longer has, say after a day, goes up afresh next time.
      if (e instanceof ApiError && e.status === 400)
        setPicked(picked.map((item) => ({ ...item, id: crypto.randomUUID(), uploaded: false })));
    } finally {
      setProgress("");
    }
  }
  return (
    <form
      className="flex shrink-0 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          add(Array.from(e.clipboardData.files));
        }
      }}
    >
      <textarea
        aria-label="Reply"
        placeholder="Reply"
        className="h-20 max-h-[25dvh] min-h-20 rounded-lg bg-muted p-3 text-sm [@media(max-height:500px)]:h-12 [@media(max-height:500px)]:min-h-12"
        value={text}
        disabled={!!progress}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {picked.length > 0 && (
        <div className="flex flex-col gap-2 [@media(max-height:500px)]:max-h-[16dvh] [@media(max-height:500px)]:overflow-y-auto [@media(max-height:500px)]:overscroll-contain">
          {picked.map((item) => (
            <Button
              key={item.id}
              variant="secondary"
              type="button"
              disabled={!!progress}
              onClick={() => setPicked(picked.filter((p) => p !== item))}
            >
              <span className="truncate">{item.file.name}</span>
              <X />
            </Button>
          ))}
        </div>
      )}
      <Failure message={error} />
      <div className="flex justify-between">
        <input
          type="file"
          hidden
          multiple
          ref={input}
          accept=".png,.jpeg,.jpg,.gif,.webp,.heic,.mp4,.mov,.webm,.pdf,.txt,.log,.csv,.md,.json"
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          disabled={!!progress}
          variant="ghost"
          size="icon"
          aria-label="Attach files"
          onClick={() => input.current?.click()}
        >
          <Paperclip />
        </Button>
        <Button type="submit" disabled={!!progress || (!text.trim() && !picked.length)} className="min-w-24">
          {progress || "Send"}
        </Button>
      </div>
    </form>
  );
}

export function Conversations({ page, ...props }: Props & { page: string }) {
  const path = apiPath(page);
  const detail = path !== LIST;
  const [list, setList] = useState(() => (detail ? undefined : last<List>(LIST)?.conversations));
  const [view, setView] = useState(() => ({ thread: detail ? last<Conversation>(path) : undefined, showNewest: true }));
  const { thread } = view;
  const [error, setError] = useState("");
  const messages = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = messages.current;
    if (pane && view.showNewest) pane.scrollTop = 0;
  }, [view]);
  async function load(show = false, first = false) {
    setError("");
    try {
      if (!detail) return setList((await read<List>(path)).conversations);
      const data = await read<Conversation>(path);
      const kept = last<List>(LIST);
      if (kept)
        keep(LIST, {
          conversations: kept.conversations.map((c) => (c.id === data.id ? { ...c, status: data.status, unread: false } : c)),
          threads: kept.threads.map((t) => (t.id === data.id ? data : t)),
        });
      else if (first) void read(LIST).catch(() => {});
      setView({ thread: data, showNewest: show });
      const latest = data.entries.at(-1);
      if (data.unread && latest) void api(path + "/read", "POST", { at: latest.at }).catch(() => {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) props.expired();
      else setError((e as Error).message);
    }
  }
  useEffect(() => {
    void load(true, true);
    // The board is one click away.
    if (!last(BOARD)) void read(BOARD).catch(() => {});
    return onReturn(() => void load());
  }, []);
  return (
    <section className={"flex flex-col gap-4" + (detail ? " min-h-0 flex-1" : "")}>
      {error ? (
        <>
          <Failure message={error} />
          <Button variant="ghost" onClick={() => void load(true)}>
            Try again
          </Button>
        </>
      ) : (
        !thread && !list && <Waiting page={page} />
      )}
      {list &&
        (!list.length ? (
          <p className="text-sm text-muted-foreground">No conversations yet.</p>
        ) : (
          list.map((c) => (
            <a
              key={c.id}
              href={"/conversations/" + c.id}
              className="-mx-2 flex items-center gap-2 rounded-md p-2 text-sm hover:bg-muted"
            >
              {c.unread && <span aria-label="New answer" className="size-2 shrink-0 rounded-full bg-vote" />}
              <span className="flex-1 truncate">{c.title}</span>
              <span className="text-xs text-muted-foreground">
                {statusLabels[c.status]}, {date(c.updatedAt)}
              </span>
            </a>
          ))
        ))}
      {thread && (
        <>
          <h2 id="conversation-title" className="sr-only">{thread.title}</h2>
          <div
            ref={messages}
            role="region"
            aria-labelledby="conversation-title"
            tabIndex={0}
            className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain"
          >
            <div className="mb-auto flex shrink-0 flex-col gap-4">
              {thread.entries.map((entry, index) => (
                <article key={entry.id} className="flex flex-col gap-1.5">
                  <p className="flex items-center gap-2 text-xs">
                    <strong>{entry.from === "you" ? "You" : entry.author || "Memnoter"}</strong>
                    <time className="text-muted-foreground">{date(entry.at, true)}</time>
                    {index === 0 && <span className="ml-auto text-muted-foreground">{statusLabels[thread.status]}</span>}
                  </p>
                  <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                    {entry.text || (!entry.files.length ? "No description" : "")}
                  </p>
                  {entry.files.map((file) => (
                    <FileView key={file.url} file={file} />
                  ))}
                </article>
              ))}
            </div>
          </div>
          <Reply {...props} path={path} sent={() => void load(true)} />
        </>
      )}
    </section>
  );
}
