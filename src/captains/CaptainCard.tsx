import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { getLocale } from "gt-react";
import { ActivityIcon, CalendarClockIcon, LaptopIcon, MessageCircleIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useThreadVisibleTurnItems } from "../../state/entities";
import {
  type Captain,
  type CaptainPresence,
  doingNow,
  previewText,
  threadKeyOf,
} from "./captains.logic";
import { type Mood, PixelAvatar } from "./PixelAvatar";

type Thread = EnvironmentThreadShell;

const PRESENCE_LABEL: Record<CaptainPresence, string | null> = {
  attention: "Needs you",
  working: "Working",
  unread: "New reply",
  idle: null,
};

export function PresenceBadge({ presence }: { presence: CaptainPresence }) {
  const label = PRESENCE_LABEL[presence];
  if (label === null) return null;
  return presence === "working" ? (
    <span
      role="img"
      aria-label={label}
      className="inline-flex h-3 w-4.5 items-center justify-center gap-0.5 rounded-full bg-emerald-700 ring-2 ring-sidebar"
    >
      {[0, 1, 2].map((dot) => (
        <span
          key={dot}
          className="size-0.5 animate-pulse bg-white motion-reduce:animate-none"
          style={{ animationDelay: `${dot * 200}ms` }}
        />
      ))}
    </span>
  ) : (
    <span
      role="img"
      aria-label={label}
      className={cn(
        "block size-2.5 rounded-full ring-2 ring-sidebar",
        presence === "attention" ? "bg-amber-500" : "bg-blue-500",
      )}
    />
  );
}

/** What a captain last said and last did. Thread rows carry neither, so this loads the thread. */
function useLatest(thread: Thread): { words: string | null; doing: string | null } {
  const items = useThreadVisibleTurnItems(scopeThreadRef(thread.environmentId, thread.id));
  const said = items.findLast(
    ({ item }) => item.type === "assistant_message" && item.text.trim().length > 0,
  );
  const last = items.at(-1);
  return {
    words: said?.item.type === "assistant_message" ? previewText(said.item.text) || null : null,
    doing: last ? doingNow(last.item) : null,
  };
}

const ASLEEP_AFTER_MS = 12 * 60 * 60 * 1000;

export function moodOf(presence: CaptainPresence, lastActive: string, now: number): Mood {
  if (presence === "attention" || presence === "working") return presence;
  return presence === "idle" && now - Date.parse(lastActive) > ASLEEP_AFTER_MS ? "asleep" : "awake";
}

export function nextRunLabel(at: string, now: number): string {
  const time = Date.parse(at);
  return new Intl.DateTimeFormat(getLocale(), {
    ...(time - now > 20 * 60 * 60 * 1000 ? { weekday: "short" } : {}),
    hour: "numeric",
    minute: "2-digit",
  }).format(time);
}

const fact = (icon: ReactNode, text: ReactNode) => (
  <div className="flex min-w-0 items-start gap-2">
    <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>
    <span className="min-w-0 text-foreground/80">{text}</span>
  </div>
);

/** The hover card: who a captain is, what it is doing, and what comes next. */
export function CaptainCard(props: {
  readonly captain: Captain;
  readonly presence: CaptainPresence;
  readonly presenceOf: (thread: Thread) => CaptainPresence;
  readonly machine: string | undefined;
  readonly nextRun: string | null;
  readonly now: number;
}) {
  const { captain, presence } = props;
  const { words, doing } = useLatest(captain.thread);
  const isBusy = props.presenceOf(captain.thread) === "working";
  const crew = captain.workers;
  return (
    <div className="flex w-64 min-w-0 flex-col gap-2.5 px-1 py-2 text-xs">
      <div className="flex items-center gap-3">
        <PixelAvatar look={captain.look} className="size-11" />
        <div className="min-w-0">
          <div className="truncate font-medium text-foreground text-sm" dir="auto">
            {captain.thread.title}
          </div>
          <div className="truncate text-muted-foreground" dir="auto">
            {captain.role || "Captain"}
          </div>
        </div>
      </div>
      <div className="grid gap-1.5">
        {isBusy && doing
          ? fact(
              <ActivityIcon className="size-3 text-emerald-600 dark:text-emerald-400" />,
              <span className="line-clamp-2 break-words" dir="auto">
                {doing}
              </span>,
            )
          : null}
        {words
          ? fact(
              <MessageCircleIcon className="size-3" />,
              <span className="line-clamp-3" dir="auto">
                {words}
              </span>,
            )
          : null}
        {props.nextRun
          ? fact(
              <CalendarClockIcon className="size-3" />,
              `Next run ${nextRunLabel(props.nextRun, props.now)}`,
            )
          : null}
        {props.machine ? fact(<LaptopIcon className="size-3" />, props.machine) : null}
      </div>
      {crew.length > 0 ? (
        <div className="grid gap-1 border-border/60 border-t pt-2">
          {crew.slice(0, 5).map((worker) => (
            <div key={threadKeyOf(worker)} className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-foreground/80" dir="auto">
                {worker.title}
              </span>
              <PresenceBadge presence={props.presenceOf(worker)} />
            </div>
          ))}
          {crew.length > 5 ? (
            <span className="text-muted-foreground">{crew.length - 5} more</span>
          ) : null}
        </div>
      ) : presence === "idle" && words === null ? (
        <p className="text-muted-foreground">Ready. Open it to give it something to do.</p>
      ) : null}
    </div>
  );
}
