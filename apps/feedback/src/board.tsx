import { useEffect, useRef, useState } from "react";
import { ChevronRight, ChevronUp, MessageSquare } from "lucide-react";
import { Button, Failure, Input, Modal, Waiting } from "./ui";
import { groupItems } from "./lib/utils/groupItems";
import type { Item } from "./lib/utils/types";
import { api, ApiError } from "./lib/utils/api";
import { BOARD, keep, last, read } from "./lib/utils/pages";
import type { Session } from "./main";

type Props = {
  session: Session;
  pending: string;
  query: string;
  searchable: (show: boolean) => void;
  action: (id: string) => void;
  clear: () => void;
  expired: () => void;
  refresh: () => void;
};

export function Board({ session, pending, query, searchable, action, clear, expired, refresh }: Props) {
  // Which visitor the list was loaded for: votes differ, so it is loaded again after signing in or out.
  const viewer = session.user?.email;
  const latest = useRef(viewer);
  latest.current = viewer;
  const [loaded, setLoaded] = useState<{ viewer?: string; items: Item[] } | undefined>(() => {
    const kept = last<{ items: Item[] }>(BOARD);
    return kept && { viewer, items: kept.items };
  });
  const items = loaded && loaded.viewer === viewer ? loaded.items : undefined;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Item | "request" | "sent">();
  const [done, setDone] = useState(() => {
    try {
      return localStorage.getItem("portal-done") === "open";
    } catch {
      return false;
    }
  });
  async function load() {
    setError("");
    try {
      const data = await read<{ items: Item[] }>(BOARD);
      if (latest.current !== viewer) return;
      setLoaded({ viewer, items: data.items });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void load();
  }, [viewer]);
  useEffect(() => {
    if (!loaded) return;
    keep(BOARD, { items: loaded.items });
    searchable(loaded.items.length > 10);
  }, [loaded]);
  useEffect(() => {
    if (!session.user || !pending || !items) return;
    clear();
    if (pending === "request") {
      setError("");
      setDialog("request");
    } else {
      const item = items.find((i) => i.id === pending);
      if (item && !item.vote) void vote(item);
    }
  }, [pending, session, items]);
  async function vote(item: Item, body?: object) {
    if (!session.user) return action(item.id);
    if (busy) return;
    setBusy(item.id);
    setError("");
    try {
      const update = await api<Pick<Item, "vote" | "votes">>(
        "/api/items/" + item.id + "/vote",
        body || !item.vote ? "PUT" : "DELETE",
        body ?? (item.vote ? undefined : {}),
      );
      setLoaded(
        (list) => list && { ...list, items: list.items.map((i) => (i.id === item.id ? { ...i, ...update } : i)) },
      );
      setDialog(undefined);
      if (body && session.askName) refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // A vote from the list is cast after signing in again. A form stays open with its text.
        if (!body) action(item.id);
        expired();
      } else if (e instanceof ApiError && e.status === 404) {
        setDialog(undefined);
        void load();
      } else setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function submit(form: FormData) {
    const values = { reason: form.get("reason"), urgent: form.has("urgent"), name: form.get("name") ?? undefined };
    if (dialog && typeof dialog === "object") return vote(dialog, values);
    setBusy("request");
    setError("");
    try {
      const result = await api<{ pending: boolean }>("/api/requests", "POST", {
        ...values,
        title: form.get("title"),
      });
      setDialog(result.pending ? "sent" : undefined);
      if (!result.pending) await load();
      if (session.askName) refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expired();
      else setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const needle = query.trim().toLocaleLowerCase();
  const groups = groupItems((items ?? []).filter((i) => i.title.toLocaleLowerCase().includes(needle)));
  const current = typeof dialog === "object" ? dialog : null;
  return (
    <>
      {!dialog && <Failure message={error} />}
      {!items ? (
        error ? (
          <Button onClick={load}>Try again</Button>
        ) : (
          <Waiting page="/" />
        )
      ) : !groups.length ? (
        <p className="py-12 text-center text-sm text-muted-foreground">
          {needle ? "No matching requests." : "No requests yet."}
        </p>
      ) : (
        groups.map((group) => {
          const folds = group.name === "Done" && !needle;
          return (
            <section key={group.name} aria-label={group.name} className="flex flex-col gap-1">
              <h2 className="flex h-8 items-center text-[13px] text-muted-foreground">
                {folds ? (
                  <button
                    className="flex items-center gap-1.5"
                    aria-expanded={done}
                    onClick={() => {
                      setDone(!done);
                      try {
                        localStorage.setItem("portal-done", done ? "folded" : "open");
                      } catch {
                        /* optional */
                      }
                    }}
                  >
                    Done {group.items.length}
                    <ChevronRight size={14} className={done ? "rotate-90" : ""} />
                  </button>
                ) : (
                  group.name
                )}
              </h2>
              {(!folds || done) && (
                <ul>
                  {group.items.map((item) => (
                    <li
                      key={item.id}
                      className="group -mx-2.5 flex items-center gap-1 rounded-md px-2.5 hover:bg-muted/70"
                    >
                      <span className="min-w-0 flex-1 py-2 text-sm leading-snug break-words pointer-coarse:text-[15px]">
                        {item.title}
                      </span>
                      {item.vote && (
                        <button
                          className="h-9 px-1.5 text-xs text-muted-foreground group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:h-11 [@media(hover:hover)]:opacity-0"
                          aria-label={(item.vote.reason ? "Edit" : "Add") + " reason for " + item.title}
                          onClick={() => {
                            setError("");
                            setDialog(item);
                          }}
                        >
                          <MessageSquare size={16} className="sm:hidden" />
                          <span className="hidden sm:inline">{item.vote.reason ? "Edit" : "Add"} reason</span>
                        </button>
                      )}
                      <button
                        aria-pressed={!!item.vote}
                        aria-busy={busy === item.id}
                        aria-label={
                          (item.vote ? "Remove your vote for " : "Vote for ") +
                          item.title +
                          ", " +
                          item.votes +
                          " votes"
                        }
                        className="flex h-9 min-w-12 items-center justify-end gap-1 text-[13px] text-muted-foreground tabular-nums aria-pressed:text-vote pointer-coarse:h-11"
                        onClick={() => void vote(item)}
                      >
                        <ChevronUp size={14} />
                        <span className="min-w-[2ch] text-right">{item.votes}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}
      {dialog && (
        <Modal
          title={current?.title ?? "New request"}
          close={() => {
            if (!busy) {
              setDialog(undefined);
              setError("");
            }
          }}
        >
          {dialog === "sent" ? (
            <p role="status" className="text-sm">
              Sent. It will appear once it has been reviewed.
            </p>
          ) : (
            <form
              className="flex flex-col gap-3 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                void submit(new FormData(e.currentTarget));
              }}
            >
              {!current && (
                <Input
                  required
                  name="title"
                  autoFocus
                  aria-label="Title"
                  placeholder="Title"
                  maxLength={200}
                  className="h-10"
                />
              )}
              <textarea
                data-slot="textarea"
                name="reason"
                aria-label="Why is it useful?"
                className="min-h-24 p-3"
                defaultValue={current?.vote?.reason ?? ""}
                placeholder={current ? "Why is it useful?" : "Why is it useful? (optional)"}
              />
              {session.askName && <Input name="name" placeholder="Name (optional)" maxLength={80} />}
              {session.repliesByEmail && (!current || current.type === "issue") && (
                <p className="text-xs text-muted-foreground">We may reply by email.</p>
              )}
              {session.authMode === "bridge" && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="urgent" defaultChecked={current?.vote?.urgent} />
                  Urgent
                </label>
              )}
              <Failure message={error} />
              <Button type="submit" className="h-10" disabled={!!busy}>
                {current ? "Save" : "Send"}
              </Button>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
