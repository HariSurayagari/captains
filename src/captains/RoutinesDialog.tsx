import { PauseIcon, PlayIcon, SkipForwardIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import type { Captain } from "./captains.logic";
import { PixelAvatar } from "./PixelAvatar";
import { isRoutineValid, RoutineFields, useScheduleLabel } from "./RoutineFields";
import {
  DEFAULT_ROUTINE,
  isLive,
  type Routine,
  type RoutineDraft,
  routinesOf,
  useRoutines,
} from "./routines";
import { useCaptainActions } from "./useCaptainActions";

/** When a routine runs, and when next. */
export function RoutineTiming({ routine }: { routine: Routine }) {
  const labelOf = useScheduleLabel();
  const { task, timeZone } = routine;
  return (
    <>
      {labelOf(task.schedule, timeZone, task.nextRunAt)}
      {!isLive(task) ? (
        ` · ${task.blockedByPolicy ?? "paused"}`
      ) : task.nextRunAt === null ? null : (
        <>
          {" · "}
          <ScheduledRelativeLabel value={task.nextRunAt} />
        </>
      )}
    </>
  );
}

/** A captain's schedule: what it does without being asked. */
export function RoutinesDialog(props: { readonly captain: Captain; readonly onClose: () => void }) {
  const { thread, look } = props.captain;
  const routines = routinesOf(useRoutines([thread.environmentId]), thread);
  const { addRoutine, runRoutine, toggleRoutine, deleteRoutine } = useCaptainActions();
  const [draft, setDraft] = useState<RoutineDraft>(DEFAULT_ROUTINE);
  const [busy, setBusy] = useState(false);
  const act = async (work: Promise<boolean>) => {
    setBusy(true);
    const done = await work;
    setBusy(false);
    return done;
  };
  const control = (label: string, icon: ReactNode, go: () => void) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      disabled={busy}
      onClick={go}
    >
      {icon}
    </Button>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5">
            <PixelAvatar look={look} className="size-7" />
            {thread.title}
          </DialogTitle>
          <DialogDescription>
            Routines run in this captain's thread, so it remembers what it did last time.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="grid grid-cols-1 gap-1">
            {routines.map((routine) => {
              const { task } = routine;
              return (
                <li key={task.id} className="flex items-center gap-1 rounded-lg border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm" dir="auto" title={task.prompt}>
                      {task.prompt}
                    </p>
                    <p className="truncate text-muted-foreground text-xs">
                      <RoutineTiming routine={routine} />
                    </p>
                  </div>
                  {control(
                    "Run now",
                    <SkipForwardIcon className="size-3.5" />,
                    () => void act(runRoutine(routine)),
                  )}
                  {control(
                    task.enabled ? "Pause" : "Resume",
                    task.enabled ? (
                      <PauseIcon className="size-3.5" />
                    ) : (
                      <PlayIcon className="size-3.5" />
                    ),
                    () => void act(toggleRoutine(routine)),
                  )}
                  {control(
                    "Delete routine",
                    <Trash2Icon className="size-3.5" />,
                    () => void act(deleteRoutine(routine)),
                  )}
                </li>
              );
            })}
            {routines.length === 0 ? (
              <li className="py-2 text-muted-foreground text-sm">Nothing scheduled yet.</li>
            ) : null}
          </ul>
          <form
            id="new-routine"
            className="mt-4 grid grid-cols-1 gap-2 border-t pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !isRoutineValid(draft)) return;
              void act(addRoutine(thread, { ...draft, prompt: draft.prompt.trim() }));
            }}
          >
            <p className="font-medium text-sm">New routine</p>
            <RoutineFields
              id="routine-cadence"
              none={false}
              value={draft}
              fallback={DEFAULT_ROUTINE}
              onChange={(next) => next && setDraft(next)}
            />
            <p className="text-muted-foreground text-xs">
              You can also just tell {thread.title} when to run, in its chat.
            </p>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={props.onClose}>
            Done
          </Button>
          <Button type="submit" form="new-routine" disabled={busy || !isRoutineValid(draft)}>
            Add routine
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
