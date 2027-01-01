import { createRoot } from "react-dom/client";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Inbox, Plus, User, Search, X } from "lucide-react";
import { Button, Input, Failure, Waiting } from "./ui";
import { mainClass } from "./skeleton";
import { SignIn } from "./auth";
import { Board } from "./board";
import { Conversations } from "./conversations";
import { apiPath, ask, forget, isConversations, last, LIST, read, receive, SESSION, type List } from "./lib/utils/pages";
import { onReturn } from "./lib/utils/conversations";
import type { load } from "./routes/page";
import "./routes/layout.css";

export type Session = Awaited<ReturnType<typeof load>>;

receive(JSON.parse(document.getElementById("answers")?.textContent || "{}"));
// Whatever did not come with the page, all at once.
ask(SESSION);
if (!isConversations(location.pathname) || last<Session>(SESSION)?.user !== null) ask(apiPath(location.pathname));

/** The page being shown. Links between the portal's own pages change it without a reload. */
function usePage() {
  const [page, setPage] = useState(location.pathname);
  useEffect(() => {
    const show = () => setPage(location.pathname);
    function follow(e: MouseEvent) {
      const link = (e.target as Element).closest?.("a");
      if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (link.origin !== location.origin || link.target || link.hasAttribute("download")) return;
      if (link.pathname !== "/" && !isConversations(link.pathname)) return;
      e.preventDefault();
      if (link.pathname !== location.pathname) history.pushState(null, "", link.pathname);
      show();
      scrollTo(0, 0);
    }
    document.addEventListener("click", follow);
    window.addEventListener("popstate", show);
    return () => {
      document.removeEventListener("click", follow);
      window.removeEventListener("popstate", show);
    };
  }, []);
  return page;
}

function Brand({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <h1 className="flex min-w-0 items-center gap-2 text-sm font-medium whitespace-nowrap sm:text-[15px]">
      <a href="/" className="flex items-center gap-2">
        {name === "Memnoter" && <img src="/memnoter.png" alt="" width={20} height={20} className="rounded-[5px]" />}
        {name}
        <span className="-ml-1 max-[383px]:sr-only">feedback</span>
      </a>
      {children}
    </h1>
  );
}

const AccountMenu = lazy(() => import("./account"));
function Account({ name }: { name: string }) {
  const button = (
    <Button variant="ghost" size="icon" aria-label="Account">
      <User />
    </Button>
  );
  return (
    <Suspense fallback={button}>
      <AccountMenu name={name} button={button} />
    </Suspense>
  );
}

function InboxLink() {
  const [unread, setUnread] = useState(() => !!last<List>(LIST)?.conversations.some((c) => c.unread));
  useEffect(() => {
    const check = () =>
      read<List>(LIST)
        .then(({ conversations }) => setUnread(conversations.some((c) => c.unread)))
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

function App({ page }: { page: string }) {
  const thread = isConversations(page);
  const [session, setSession] = useState(() => last<Session>(SESSION));
  const [error, setError] = useState("");
  const [login, setLogin] = useState(false);
  const [pending, setPending] = useState("");
  const [search, setSearch] = useState<string | null>(null);
  const [long, setLong] = useState(false);
  const searchable = long && !thread;
  async function refresh() {
    try {
      const data = await read<Session>(SESSION);
      setSession(data);
      setError("");
      setLogin(isConversations(location.pathname) && !data.user);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => setSearch(null), [thread]);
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
    forget();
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
  if (!session)
    return (
      <>
        <header className="flex min-h-11 items-center">
          {document.documentElement.dataset.brand === "memnoter" && <Brand name="Memnoter" />}
        </header>
        <Waiting page={page} />
      </>
    );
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
          <Brand name={session.brand}>
            {thread && (
              <>
                <span aria-hidden="true" className="font-normal text-muted-foreground">
                  /
                </span>
                <a href="/conversations" className="font-normal text-muted-foreground hover:text-foreground">
                  Conversations
                </a>
              </>
            )}
          </Brand>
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
            <Account name={session.user.name || session.user.email} />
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
            key={session.user.email + page}
            page={page}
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
          session={session}
          query={search ?? ""}
          searchable={setLong}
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
            forget();
            void refresh();
          }}
        />
      )}
    </>
  );
}

function Portal() {
  const page = usePage();
  return (
    <main className={mainClass(page)}>
      <App page={page} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Portal />);
