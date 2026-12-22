import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ContextMenuItem } from "@t3tools/contracts";
import { getLocale } from "gt-react";
import { type MouseEvent, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "~/lib/utils";
import type { Captain } from "./captains.logic";
import { PixelAvatar } from "./PixelAvatar";
import { dayStart, isLive, plannedRuns, postsToThread, type Routine, routinesOf } from "./routines";
import { RoutineTiming } from "./RoutinesDialog";
import { useCaptainActions } from "./useCaptainActions";

const DAYS = 7;

const dateLabel = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(getLocale(), options).format(at);

/** The week ahead: every scheduled run on every connected machine. */
export function CalendarView(props: {
  readonly routines: ReadonlyArray<Routine>;
  readonly captains: ReadonlyArray<Captain>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly rowClassName: string;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
  /** Opens the full schedule page, on one task when given. */
  readonly onManage: (routine: Routine | null) => void;
  readonly showMenu: (
    event: MouseEvent,
    items: ReadonlyArray<ContextMenuItem<string>>,
  ) => Promise<string | null>;
}) {
  const { routines, captains } = props;
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const { runRoutine, toggleRoutine, deleteRoutine } = useCaptainActions();
  const [chosen, setChosen] = useState<number | null>(null);
  const days = Array.from({ length: DAYS }, (_, index) => dayStart(now, index));
  const end = dayStart(now, DAYS);
  const runs = plannedRuns(routines, end);
  const runsOn = (day: number) => runs.filter((run) => dayStart(Math.max(run.at, now)) === day);
  const shownDays = days.filter((day) =>
    chosen === null || !days.includes(chosen) ? runsOn(day).length > 0 : day === chosen,
  );
  const planned = new Set(runs.map(({ task }) => task.id));
  const others = routines.filter(({ task }) => !planned.has(task.id));

  const row = (routine: Routine, at: number | null) => {
    const { environmentId, task } = routine;
    const captain = captains.find((entry) => routinesOf([routine], entry.thread).length > 0);
    const thread = postsToThread(task)
      ? props.threads.find(
          (entry) => entry.environmentId === environmentId && entry.id === task.threadId,
        )
      : undefined;
    const manage = () => props.onManage(routine);
    const openMenu = async (event: MouseEvent) => {
      const picked = await props.showMenu(event, [
        ...(task.schedule.type === "webhook" ? [] : [{ id: "run", label: "Run now" }]),
        { id: "toggle", label: task.enabled ? "Pause" : "Resume" },
        { id: "edit", label: "Edit…" },
        { id: "delete", label: "Delete", destructive: true, separatorBefore: true },
      ]);
      if (picked === "run") void runRoutine(routine);
      else if (picked === "toggle") void toggleRoutine(routine);
      else if (picked === "edit") manage();
      else if (picked === "delete") void deleteRoutine(routine);
    };
    return (
      <button
        key={`${task.id}:${at}`}
        type="button"
        title={task.prompt}
        onClick={() => (thread ? props.onOpen(thread) : manage())}
        onContextMenu={(event) => void openMenu(event)}
        className={cn(props.rowClassName, "gap-2.5 px-2 py-1.5", !isLive(task) && "opacity-60")}
      >
        {captain ? (
          <PixelAvatar look={captain.look} className="size-6" />
        ) : (
          <span aria-hidden className="flex size-6 shrink-0 items-center justify-center">
            <span className="size-2 rounded-full border-2 border-sidebar-muted-foreground" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm" dir="auto">
            {captain ? task.prompt : task.title}
          </span>
          <span className="block truncate text-sidebar-muted-foreground text-xs">
            {captain ? captain.thread.title : null}
            {captain && at === null ? " · " : null}
            {captain && at !== null ? null : <RoutineTiming routine={routine} />}
          </span>
        </span>
        {at === null ? null : (
          <span className="shrink-0 text-sidebar-muted-foreground text-xs tabular-nums">
            {dateLabel(at, { hour: "numeric", minute: "2-digit" })}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-1 pt-2">
      <div role="group" aria-label="Days" className="grid grid-cols-7 gap-0.5 px-1 pb-1">
        {days.map((day) => (
          <button
            key={day}
            type="button"
            aria-label={dateLabel(day, { weekday: "long", month: "long", day: "numeric" })}
            aria-pressed={chosen === day}
            onClick={() => setChosen((current) => (current === day ? null : day))}
            className="flex cursor-pointer flex-col items-center gap-0.5 rounded-lg border border-transparent py-1.5 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:border-indigo-500/40 aria-pressed:bg-indigo-500/12"
          >
            <span className="text-2xs text-sidebar-muted-foreground">
              {dateLabel(day, { weekday: "narrow" })}
            </span>
            <span
              className={cn(
                "text-sm tabular-nums",
                day === days[0] && "font-semibold text-indigo-600 dark:text-indigo-300",
              )}
            >
              {new Date(day).getDate()}
            </span>
            <span
              aria-hidden
              className={cn("size-1 rounded-full", runsOn(day).length > 0 && "bg-blue-500")}
            />
          </button>
        ))}
      </div>
      {shownDays.map((day) => (
        <section key={day} className="pt-1">
          <h3 className="flex items-center gap-2 px-2 py-1 font-semibold text-sidebar-muted-foreground text-xs uppercase tracking-widest">
            {day === days[0]
              ? "Today"
              : day === days[1]
                ? "Tomorrow"
                : dateLabel(day, { weekday: "long" })}
            <span aria-hidden className="h-px flex-1 bg-sidebar-border" />
          </h3>
          {runsOn(day).map((run) => row(run, run.at))}
          {runsOn(day).length === 0 ? (
            <p className="px-2 py-2 text-sidebar-muted-foreground text-xs">Nothing scheduled.</p>
          ) : null}
        </section>
      ))}
      {chosen === null && others.length > 0 ? (
        <section className="pt-1">
          <h3 className="flex items-center gap-2 px-2 py-1 font-semibold text-sidebar-muted-foreground text-xs uppercase tracking-widest">
            Later and paused
            <span aria-hidden className="h-px flex-1 bg-sidebar-border" />
          </h3>
          {others.map((routine) => row(routine, null))}
        </section>
      ) : null}
      {routines.length === 0 ? (
        <p className="px-2 py-4 text-center text-sidebar-muted-foreground text-xs">
          Nothing scheduled. Give a captain a routine, or ask any agent to do something every day.
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => props.onManage(null)}
        className={cn(props.rowClassName, "mt-1 px-2 py-1.5 text-sidebar-muted-foreground text-xs")}
      >
        Manage all schedules
      </button>
    </div>
  );
}
