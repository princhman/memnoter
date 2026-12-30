import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Inbox, Plus, User, Search, X } from "lucide-react";
import { Button, Input, Failure } from "./ui";
import { SignIn } from "./auth";
import { Board } from "./board";
import { Conversations } from "./conversations";
import { api } from "./lib/utils/api";
import { onReturn, type Summary } from "./lib/utils/conversations";
import type { load } from "./routes/page";
import "./routes/layout.css";

export type Session = Awaited<ReturnType<typeof load>>;
const thread = location.pathname.startsWith("/conversations");
function InboxLink() {
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    const check = () =>
      api<{ conversations: Summary[] }>("/api/conversations")
        .then((data) => setUnread(data.conversations.some((c) => c.unread)))
        .catch(() => {});
    void check();
    return onReturn(check);
  }, []);
  return (
    <a
      href="/conversations"
      aria-label={unread ? "Conversations, new answer" : "Conversations"}
      title="Conversations"
      className="relative grid size-9 place-items-center rounded-md hover:bg-muted pointer-coarse:size-11"
    >
      <Inbox size={16} />
      {unread && <span className="absolute top-2 right-1 size-1.5 rounded-full bg-vote" />}
    </a>
  );
}

function App() {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState("");
  const [login, setLogin] = useState(false);
  const [pending, setPending] = useState("");
  const [search, setSearch] = useState<string | null>(null);
  const [searchable, setSearchable] = useState(false);
  async function refresh() {
    try {
      const data = await api<Session>("/api/session");
      setSession(data);
      setError("");
      setLogin(thread && !data.user);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!searchable || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") setSearch(null);
      if ((e.key === "/" && search === null) || ((e.metaKey || e.ctrlKey) && e.key === "k")) {
        e.preventDefault();
        setSearch("");
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [searchable, search]);
  function expired() {
    setSession(current => current && { ...current, user: null, conversations: false });
    setLogin(true);
  }
  function action(next = "") {
    setPending(next);
    if (!session?.user) {
      if (session?.loginUrl) location.assign(session.loginUrl);
      else setLogin(true);
    }
  }
  if (error)
    return (
      <>
        <Failure message={error} />
        <Button onClick={refresh}>Try again</Button>
      </>
    );
  if (!session) return <p role="status">Loading…</p>;
  if (!session.connected)
    return session.canConnect && session.hasSetupSecret ? (
      <form method="post" action="/?/connect" className="mx-auto flex max-w-xs flex-col gap-3">
        <Input type="password" name="secret" placeholder="Setup secret" required />
        <Button type="submit">Connect Linear</Button>
      </form>
    ) : (
      <p>This portal is not connected yet.</p>
    );
  return (
    <>
      <header className="flex min-h-11 items-center justify-between gap-2">
        {search !== null ? (
          <>
            <Input
              type="search"
              autoFocus
              aria-label="Search requests"
              value={search}
              placeholder="Search requests"
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button aria-label="Close search" variant="ghost" size="icon" onClick={() => setSearch(null)}>
              <X />
            </Button>
          </>
        ) : (
          <h1 className="text-sm font-medium whitespace-nowrap sm:text-[15px]">
            <a href="/" className="flex items-center gap-2">
              {session.brand === "Memnoter" && (
                <img src="/memnoter.png" alt="" width={20} className="rounded-[5px]" />
              )}
              {session.brand}
              <span className="-ml-1 max-[383px]:sr-only">feedback</span>
            </a>
          </h1>
        )}
        <div
          className={"-mr-2 flex items-center text-muted-foreground " + (search !== null ? "max-sm:hidden" : "")}
        >
          {searchable && search === null && (
            <Button
              variant="ghost"
              size="icon"
              title="Search requests"
              aria-label="Search requests"
              onClick={() => setSearch("")}
            >
              <Search />
            </Button>
          )}
          {!thread && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="New request"
              title="New request"
              onClick={() => action("request")}
            >
              <Plus />
            </Button>
          )}
          {!thread && session.conversations && <InboxLink />}
          {session.user ? (
            <>
              <Button variant="ghost" size="icon" aria-label="Account" popoverTarget="account">
                <User />
              </Button>
              <div
                id="account"
                popover="auto"
                className="fixed inset-auto top-20 left-1/2 max-w-[90vw] -translate-x-1/2 rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-lg"
              >
                <p className="break-all text-muted-foreground">{session.user.name || session.user.email}</p>
                <a className="mt-2 block" href="/logout">
                  Sign out
                </a>
              </div>
            </>
          ) : (
            !thread && (
              <Button variant="ghost" onClick={() => action()}>
                Sign in
              </Button>
            )
          )}
        </div>
      </header>
      {thread ? (
        session.user ? (
          <Conversations
            key={session.user.email}
            maxVideoMb={session.maxVideoMb}
            expired={expired}
          />
        ) : (
          <div className="text-center text-sm">
            Sign in to see your conversations.
            <Button className="mx-auto mt-3 block" onClick={() => action()}>
              Sign in
            </Button>
          </div>
        )
      ) : (
        <Board
          key={session.user?.email}
          session={session}
          query={search ?? ""}
          searchable={setSearchable}
          pending={pending}
          action={action}
          clear={() => setPending("")}
          expired={expired}
          refresh={refresh}
        />
      )}
      {login && (
        <SignIn
          close={() => {
            setPending("");
            setLogin(false);
          }}
          finish={() => {
            setLogin(false);
            void refresh();
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-6 sm:px-6 sm:py-12">
    <App />
  </main>,
);
