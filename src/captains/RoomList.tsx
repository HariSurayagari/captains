import { useNavigate, useParams } from "@tanstack/react-router";
import { HashIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { cn } from "~/lib/utils";
import type { Captain } from "./captains.logic";
import { PixelAvatar } from "./PixelAvatar";
import { MAX_ROOM_MEMBERS, type Room, roomApi, useRooms } from "./rooms";

function RoomDialog(props: {
  readonly captains: ReadonlyArray<Captain>;
  readonly onClose: () => void;
  readonly onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<ReadonlyArray<string>>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isFull = chosen.length >= MAX_ROOM_MEMBERS;
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const members = props.captains
        .filter((captain) => chosen.includes(captain.key))
        .map(({ thread, role }) => ({ threadId: thread.id, title: thread.title, role }));
      props.onCreated(await roomApi.create(name, members));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not create the room.");
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogPopup className="sm:max-w-sm">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <DialogHeader>
            <DialogTitle>New room</DialogTitle>
            <DialogDescription>Captains in a room see and answer each other.</DialogDescription>
          </DialogHeader>
          <DialogPanel className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="room-name">Name</Label>
              <Input
                id="room-name"
                autoFocus
                dir="auto"
                maxLength={60}
                placeholder="Checkout redesign"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div role="group" aria-label="Captains" className="grid gap-1">
              {props.captains.map(({ key, thread, role, look }) => {
                const isIn = chosen.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={isIn}
                    disabled={!isIn && isFull}
                    onClick={() =>
                      setChosen(isIn ? chosen.filter((entry) => entry !== key) : [...chosen, key])
                    }
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-transparent p-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-accent"
                  >
                    <PixelAvatar look={look} className="size-7" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" dir="auto">
                        {thread.title}
                      </span>
                      <span className="block truncate text-muted-foreground text-xs" dir="auto">
                        {role || "Captain"}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            <p
              role="status"
              className={cn("text-xs", error ? "text-destructive" : "text-muted-foreground")}
            >
              {error ??
                (props.captains.length < 2
                  ? "Create at least two captains on this machine first."
                  : `Pick 2 to ${MAX_ROOM_MEMBERS}. ${chosen.length} picked.`)}
            </p>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || name.trim() === "" || chosen.length < 2}>
              Create room
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function statusOf(room: Room): string {
  if (room.question !== null) return "Needs your answer";
  if (!room.running) return `${room.members.length} agents`;
  const speaker = room.members.find((member) => member.threadId === room.speaking);
  return speaker ? `${speaker.name} is thinking` : "Working";
}

/** The rooms, above the captains. Draws nothing where there is no room service. */
export function RoomList(props: {
  /** The captains on the machine that runs the rooms. */
  readonly captains: ReadonlyArray<Captain>;
  readonly rowClassName: string;
  readonly iconButtonClassName: string;
  readonly onOpened: () => void;
}) {
  const rooms = useRooms();
  const navigate = useNavigate();
  const { roomId } = useParams({ strict: false }) as { roomId?: string };
  const [creating, setCreating] = useState(false);
  if (rooms === null) return null;
  const open = (id: string) => {
    props.onOpened();
    void navigate({ to: "/rooms/$roomId", params: { roomId: id } });
  };
  return (
    <section aria-label="Rooms" className="pb-2">
      <div className="flex h-10 items-center gap-0.5 ps-2 pe-0.5">
        <span className="flex-1 font-medium text-sidebar-muted-foreground text-sm">Rooms</span>
        <button
          type="button"
          aria-label="New room"
          onClick={() => setCreating(true)}
          className={props.iconButtonClassName}
        >
          <PlusIcon className="size-4.5" />
        </button>
      </div>
      {rooms.map((room) => (
        <button
          key={room.id}
          type="button"
          aria-current={room.id === roomId ? "page" : undefined}
          onClick={() => open(room.id)}
          className={cn(
            props.rowClassName,
            "gap-3 px-2 py-1.5",
            room.id === roomId && "bg-sidebar-row-active hover:bg-sidebar-row-active",
          )}
        >
          <HashIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-sm" dir="auto">
              {room.name}
            </span>
            <span className="block truncate text-sidebar-muted-foreground text-xs">
              {statusOf(room)}
            </span>
          </span>
          {room.question !== null || room.running ? (
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-full",
                room.question === null ? "bg-success" : "bg-warning",
              )}
            />
          ) : null}
        </button>
      ))}
      {creating ? (
        <RoomDialog
          captains={props.captains}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            open(id);
          }}
        />
      ) : null}
    </section>
  );
}
