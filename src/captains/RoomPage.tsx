import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpIcon, EllipsisIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTimeLabel } from "../sidebar/SidebarThreadRow";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { cn } from "~/lib/utils";
import { PresenceBadge } from "./CaptainCard";
import { type CaptainLook, lookOf, threadPresence } from "./captains.logic";
import { type Mood, PixelAvatar } from "./PixelAvatar";
import {
  linesOf,
  mentionAt,
  type Room,
  type RoomEntry,
  type RoomMember,
  roomApi,
  splitThreads,
  useRooms,
} from "./rooms";

const LOST_LOOK: CaptainLook = { name: "bot", color: "gray" };
const NAMES = new Intl.ListFormat("en", { type: "conjunction" });

/** Runs a change and says so when it fails. */
const attempt = async (title: string, change: () => Promise<unknown>) => {
  try {
    await change();
    return true;
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : "Try again.",
      }),
    );
    return false;
  }
};

/** A member's face. Its look lives on its captain's thread. */
function MemberAvatar(props: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: string;
  readonly className?: string;
  readonly mood?: Mood | undefined;
}) {
  const shell = useThreadShell(
    props.environmentId && scopeThreadRef(props.environmentId, props.threadId as ThreadId),
  );
  return (
    <PixelAvatar
      look={shell?.group ? lookOf(shell.group) : LOST_LOOK}
      className={props.className ?? "size-8"}
      mood={props.mood}
    />
  );
}

/** Colors the mentions in the user's own words. */
const MentionText = (props: { readonly text: string }) =>
  props.text.split(/((?:^|(?<=\s))@[a-z0-9][a-z0-9_-]*)/giu).map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="font-semibold text-info-foreground">
        {part}
      </span>
    ) : (
      part
    ),
  );

const MENTION_HIGHLIGHT = "room-mention";

/** An agent's Markdown with its mentions colored. The text stays as T3 Code drew it. */
function AgentText(props: { readonly text: string; readonly thread: ScopedThreadRef }) {
  const { text, thread } = props;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Browsers without highlights show plain mentions.
    if (!box.current || !("highlights" in CSS)) return;
    let highlight = CSS.highlights.get(MENTION_HIGHLIGHT);
    if (!highlight) {
      highlight = new Highlight();
      CSS.highlights.set(MENTION_HIGHLIGHT, highlight);
    }
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(box.current, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest("code, pre, a")) continue;
      for (const match of (node.textContent ?? "").matchAll(
        /(?<![\w@./])@[a-z0-9][a-z0-9_-]*/giu,
      )) {
        const range = new Range();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        ranges.push(range);
        highlight.add(range);
      }
    }
    return () => {
      for (const range of ranges) highlight.delete(range);
    };
  }, [text]);
  return (
    <div ref={box}>
      <ChatMarkdown
        text={text}
        cwd={undefined}
        environmentId={thread.environmentId}
        threadRef={thread}
      />
    </div>
  );
}

function WorkCard(props: { readonly thread: ScopedThreadRef; readonly startedBy: string }) {
  const navigate = useNavigate();
  const ref = props.thread;
  const shell = useThreadShell(ref);
  if (shell === null)
    return (
      <p className="mt-2 text-muted-foreground text-xs">
        {props.startedBy} linked a thread that is not on this machine any more.
      </p>
    );
  const presence = threadPresence(shell, shell.lastVisitedAt ?? undefined);
  const status =
    presence === "working"
      ? "Working"
      : presence === "attention"
        ? "Needs you"
        : shell.latestRun?.completedAt
          ? "Done"
          : "Open";
  return (
    <button
      type="button"
      onClick={() =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
      }
      className="mt-2 flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold text-sm" dir="auto">
          {shell.title}
        </span>
        <span className="block truncate text-muted-foreground text-xs">
          Started by {props.startedBy}
        </span>
      </span>
      <PresenceBadge presence={presence} />
      <span className="shrink-0 text-muted-foreground text-xs">{status}</span>
    </button>
  );
}

function Message(props: {
  readonly entry: RoomEntry;
  readonly room: Room;
  readonly environmentId: EnvironmentId;
  readonly onAnswer: (text: string) => void;
}) {
  const { entry, environmentId, room } = props;
  const navigate = useNavigate();
  if (entry.from.kind === "user")
    return (
      <div
        className="max-w-4/5 self-end whitespace-pre-wrap rounded-xl bg-secondary px-3 py-2 text-sm wrap-anywhere"
        dir="auto"
      >
        <MentionText text={entry.text} />
      </div>
    );
  const { name, threadId } = entry.from;
  const ref = scopeThreadRef(environmentId, threadId as ThreadId);
  const openThread = () =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  if (entry.kind === "error")
    return (
      <p className="ps-11 text-muted-foreground text-xs">
        {name} {entry.text}{" "}
        <button
          type="button"
          onClick={openThread}
          className="cursor-pointer rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Open its thread
        </button>
      </p>
    );
  const isQuestion = room.question === entry.seq;
  const { text, threads } = splitThreads(entry.text, environmentId);
  const role = room.members.find((member) => member.threadId === threadId)?.role;
  return (
    <article
      aria-label={`Message from ${name}`}
      className={cn("flex gap-3", isQuestion && "rounded-xl border border-warning p-3")}
    >
      <MemberAvatar environmentId={environmentId} threadId={threadId} />
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground text-xs">
          <button
            type="button"
            onClick={openThread}
            className="cursor-pointer rounded-sm font-semibold text-foreground text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {name}
          </button>
          {isQuestion ? (
            <span className="font-semibold text-foreground">Needs your answer</span>
          ) : (
            <>
              {role ? <span>{role}</span> : null}
              <RelativeTimeLabel timestamp={entry.at} />
              {entry.late ? <span>answering your earlier message</span> : null}
            </>
          )}
        </header>
        {text === "" ? null : <AgentText text={text} thread={ref} />}
        {threads.map((thread) => (
          <WorkCard
            key={`${thread.environmentId}/${thread.threadId}`}
            thread={thread}
            startedBy={name}
          />
        ))}
        {isQuestion && entry.options ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {entry.options.map((option, index) => (
              <Button
                key={`${index}:${option}`}
                variant={index === 0 ? "default" : "outline"}
                size="multiline"
                className="max-w-full text-start"
                onClick={() => props.onAnswer(`@${name} ${option}`)}
              >
                {option}
              </Button>
            ))}
          </div>
        ) : entry.options ? (
          <p className="mt-2 text-muted-foreground text-xs">Offered: {entry.options.join(" · ")}</p>
        ) : null}
      </div>
    </article>
  );
}

function Composer(props: {
  readonly members: ReadonlyArray<RoomMember>;
  readonly running: boolean;
  readonly onSend: (text: string) => Promise<boolean>;
  readonly onStop: () => void;
}) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [chosen, setChosen] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const mention = dismissed ? null : mentionAt(text, caret, props.members);
  const active = mention ? Math.min(chosen, mention.names.length - 1) : 0;

  const pick = (name: string) => {
    if (!mention) return;
    const before = `${text.slice(0, mention.start)}${name} `;
    // Drawn at once, so the caret is in place before the next key.
    flushSync(() => {
      setText(before + text.slice(caret).trimStart());
      setCaret(before.length);
    });
    field.current?.focus();
    field.current?.setSelectionRange(before.length, before.length);
  };
  const submit = async () => {
    if (text.trim() === "" || sending) return;
    setSending(true);
    const sent = await props.onSend(text);
    setSending(false);
    // Keep anything typed while it was being sent.
    if (sent) setText((current) => (current === text ? "" : current));
    field.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Enter also ends a word in Japanese, Chinese and Korean input.
    if (event.nativeEvent.isComposing) return;
    if (mention) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step !== 0) setChosen((active + step + mention.names.length) % mention.names.length);
      else if (event.key === "Enter" || event.key === "Tab") pick(mention.names[active]!);
      else if (event.key === "Escape") setDismissed(true);
      else return;
      event.preventDefault();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <form
      className="relative mx-auto w-full max-w-3xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {mention ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Who answers"
          className="absolute start-4 bottom-full z-10 mb-1 min-w-40 rounded-lg border bg-popover p-1 text-sm shadow-lg"
        >
          {mention.names.map((name, index) => (
            <li
              key={name}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onPointerDown={(event) => {
                event.preventDefault();
                pick(name);
              }}
              className="cursor-pointer rounded-md px-2 py-1.5 aria-selected:bg-accent"
            >
              @{name}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-end gap-2 rounded-xl border bg-card p-2 ps-3 focus-within:border-ring">
        <textarea
          ref={field}
          role="combobox"
          aria-label="Message the room"
          aria-autocomplete="list"
          aria-expanded={mention !== null}
          aria-controls={mention ? listId : undefined}
          aria-activedescendant={mention ? `${listId}-${active}` : undefined}
          placeholder="Message the room. Type @ to choose who answers"
          dir="auto"
          rows={1}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setChosen(0);
            setDismissed(false);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          className="field-sizing-content max-h-48 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
        />
        {props.running ? (
          <Button variant="ghost" onClick={props.onStop}>
            Stop round
          </Button>
        ) : null}
        <Button
          type="submit"
          size="icon"
          aria-label="Send"
          disabled={text.trim() === "" || sending}
        >
          <ArrowUpIcon />
        </Button>
      </div>
    </form>
  );
}

const Notice = (props: { readonly children: string }) => (
  <p className="m-auto p-6 text-center text-muted-foreground text-sm">{props.children}</p>
);

export function RoomPage(props: { readonly roomId: string }) {
  const { roomId } = props;
  const rooms = useRooms();
  const environmentId = usePrimaryEnvironmentId();
  const navigate = useNavigate();
  const room = rooms?.find(({ id }) => id === roomId);
  const scroller = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const lastSeq = room?.log.at(-1)?.seq;
  const speaker = room?.members.find((member) => member.threadId === room.speaking);
  const speakerId = speaker?.threadId;

  // New messages keep the end in view, unless the user has scrolled up to read.
  useEffect(() => {
    const element = scroller.current;
    if (element && follows.current) element.scrollTop = element.scrollHeight;
  }, [lastSeq, speakerId]);
  // So does a smaller window, such as when a phone opens its keyboard.
  const hasRoom = room !== undefined;
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (follows.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasRoom]);

  const post = (text: string) => {
    follows.current = true;
    return attempt("Could not send the message", () => roomApi.post(roomId, text));
  };
  const remove = async (name: string) => {
    const confirmed = await requestConfirmDialog(
      `Delete ${name} and its messages? Its captains and their threads stay.`,
    );
    if (!confirmed) return;
    if (await attempt("Could not delete the room", () => roomApi.remove(roomId)))
      void navigate({ to: "/" });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("room", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="min-w-0 flex-1 truncate font-semibold text-sm" dir="auto">
          {room ? `# ${room.name}` : "Room"}
        </h1>
        {room ? (
          <>
            <ul aria-label="In this room" className="hidden items-center gap-2 sm:flex">
              {room.members.map((member) => (
                <li key={member.threadId} title={member.name}>
                  <MemberAvatar
                    environmentId={environmentId}
                    threadId={member.threadId}
                    className="size-6"
                  />
                  <span className="sr-only">{member.name}</span>
                </li>
              ))}
            </ul>
            <span className="text-muted-foreground text-xs sm:hidden">
              {room.members.length} agents
            </span>
            <Menu>
              <MenuTrigger
                render={<Button variant="ghost" size="icon-sm" aria-label="Room options" />}
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem variant="destructive" onClick={() => void remove(room.name)}>
                  Delete room…
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        ) : null}
      </WorkspacePageHeader>
      {room && environmentId ? (
        <>
          <div
            ref={scroller}
            onScroll={(event) => {
              const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
              follows.current = scrollHeight - scrollTop - clientHeight < 80;
            }}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            <div
              role="log"
              aria-label="Messages"
              className="mx-auto flex max-w-3xl flex-col gap-4 p-4"
            >
              {room.log.length === 0 ? (
                <Notice>
                  Everyone here sees every message. Without a mention, they all get a turn.
                </Notice>
              ) : null}
              {(room.log[0]?.seq ?? 1) > 1 ? (
                <Notice>Older messages are kept in the archive file next to the rooms.</Notice>
              ) : null}
              {linesOf(room.log).map((line) =>
                line.kind === "passes" ? (
                  <p key={line.key} className="ps-11 text-muted-foreground text-xs">
                    {NAMES.format(line.names)} had nothing to add
                  </p>
                ) : (
                  <Message
                    key={line.entry.seq}
                    entry={line.entry}
                    room={room}
                    environmentId={environmentId}
                    onAnswer={(text) => void post(text)}
                  />
                ),
              )}
              {speaker ? (
                <p className="flex items-center gap-3 text-muted-foreground text-xs">
                  <MemberAvatar
                    environmentId={environmentId}
                    threadId={speaker.threadId}
                    mood="working"
                  />
                  {speaker.name} is thinking
                </p>
              ) : null}
            </div>
          </div>
          <Composer
            members={room.members}
            running={room.running}
            onSend={post}
            onStop={() => void attempt("Could not stop the round", () => roomApi.stop(roomId))}
          />
        </>
      ) : (
        <Notice>
          {rooms === null ? "Connecting to the room service…" : "This room does not exist anymore."}
        </Notice>
      )}
    </SidebarInset>
  );
}
