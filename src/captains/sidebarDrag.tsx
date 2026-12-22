import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { type ReactNode, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
} from "../chat/threadContextDrag";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import type { Captain } from "./captains.logic";

type Thread = EnvironmentThreadShell;
type Point = { readonly x: number; readonly y: number };

export type Dragged =
  | { readonly kind: "threads"; readonly threads: ReadonlyArray<Thread> }
  | { readonly kind: "captain"; readonly captain: Captain }
  | { readonly kind: "section"; readonly key: string; readonly name: string };

/** Where a release lands. `before` is the row, tile or section that it lands in front of. */
export type DropTarget =
  | { readonly kind: "section"; readonly key: string; readonly before: string | null }
  | { readonly kind: "crew"; readonly key: string }
  | { readonly kind: "chats" }
  | { readonly kind: "new-section" }
  | { readonly kind: "tiles"; readonly before: string | null }
  | { readonly kind: "top"; readonly before: string | null }
  | { readonly kind: "section-place"; readonly before: string | null };

/** Drop areas and the rows in them carry these, so a drag can read the live layout. */
export const DROP = {
  section: "data-drop-section",
  sectionHeading: "data-drop-heading",
  crew: "data-drop-crew",
  crewGroup: "data-drop-crew-group",
  chats: "data-drop-chats",
  newSection: "data-drop-new",
  tiles: "data-drop-tiles",
  top: "data-drop-top",
  captain: "data-drop-captain",
  threadRows: "data-drop-rows",
} as const;

export const useSidebarDrag = create<{
  readonly item: Dragged | null;
  readonly target: DropTarget | null;
  readonly point: Point;
}>(() => ({ item: null, target: null, point: { x: 0, y: 0 } }));

const under = (point: Point, attribute: string): HTMLElement | null => {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    const hit = element.closest<HTMLElement>(`[${attribute}]`);
    if (hit) return hit;
  }
  return null;
};

/** The first of `elements` whose middle is past the pointer, read by `attribute`. */
function rowAfter(
  elements: Iterable<HTMLElement>,
  attribute: string,
  point: Point,
  skip: ReadonlyArray<string>,
): string | null {
  for (const element of elements) {
    const key = element.getAttribute(attribute);
    if (key === null || skip.includes(key)) continue;
    const { top, height } = element.getBoundingClientRect();
    if (point.y < top + height / 2) return key;
  }
  return null;
}

function targetAt(item: Dragged, point: Point): DropTarget | null {
  if (item.kind === "section") {
    const headings = document.querySelectorAll<HTMLElement>(`[${DROP.sectionHeading}]`);
    return {
      kind: "section-place",
      before: rowAfter(headings, DROP.sectionHeading, point, [item.key]),
    };
  }
  if (item.kind === "threads") {
    const crew = under(point, DROP.crew);
    if (crew) {
      const group = crew.getAttribute(DROP.crewGroup);
      const inIt = item.threads.every((thread) => thread.group?.id === group);
      return inIt ? null : { kind: "crew", key: crew.getAttribute(DROP.crew)! };
    }
    if (under(point, DROP.newSection)) return { kind: "new-section" };
  }
  const section = under(point, DROP.section);
  if (section) {
    const rows = section.querySelectorAll<HTMLElement>(
      item.kind === "threads" ? `[${DROP.threadRows}] > [data-thread-item]` : `[${DROP.captain}]`,
    );
    const attribute = item.kind === "threads" ? "data-thread-item" : DROP.captain;
    const skip = item.kind === "captain" ? [item.captain.key] : draggedKeys;
    return {
      kind: "section",
      key: section.getAttribute(DROP.section)!,
      before: rowAfter(rows, attribute, point, skip),
    };
  }
  if (item.kind === "threads")
    return under(point, DROP.chats) && item.threads.some((thread) => thread.group)
      ? { kind: "chats" }
      : null;
  // First: the place to drop a tile as a row sits in the tiles' own header.
  const top = under(point, DROP.top);
  if (top)
    return {
      kind: "top",
      before: rowAfter(
        top.querySelectorAll<HTMLElement>(`[${DROP.captain}]`),
        DROP.captain,
        point,
        [item.captain.key],
      ),
    };
  const tiles = under(point, DROP.tiles);
  if (tiles?.getAttribute(DROP.tiles) === "rows")
    return {
      kind: "tiles",
      before: rowAfter(
        tiles.querySelectorAll<HTMLElement>(`[${DROP.captain}]`),
        DROP.captain,
        point,
        [item.captain.key],
      ),
    };
  if (tiles) {
    for (const tile of tiles.querySelectorAll<HTMLElement>(`[${DROP.captain}]`)) {
      const key = tile.getAttribute(DROP.captain)!;
      if (key === item.captain.key) continue;
      const { top, bottom, left, width } = tile.getBoundingClientRect();
      if (point.y < top || (point.y < bottom && point.x < left + width / 2))
        return { kind: "tiles", before: key };
    }
    return { kind: "tiles", before: null };
  }
  return null;
}

let draggedKeys: ReadonlyArray<string> = [];
let scrollFrame = 0;

const viewport = () =>
  document
    .querySelector(`[${DROP.tiles}]`)
    ?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null;

const EDGE = 48;
const MAX_STEP = 14;

/** Scrolls while the pointer rests near the top or bottom, faster the closer it is. */
function scrollNearEdges() {
  scrollFrame = requestAnimationFrame(scrollNearEdges);
  const { item, point } = useSidebarDrag.getState();
  const list = viewport();
  if (item === null || list === null) return;
  const { top, bottom, left, right } = list.getBoundingClientRect();
  if (point.x < left || point.x > right) return;
  const step =
    point.y < top + EDGE
      ? -Math.min(1, (top + EDGE - point.y) / EDGE)
      : point.y > bottom - EDGE
        ? Math.min(1, (point.y - bottom + EDGE) / EDGE)
        : 0;
  if (step === 0) return;
  const before = list.scrollTop;
  list.scrollTop += step * MAX_STEP;
  if (list.scrollTop !== before) aim(item, point);
}

const sameTarget = (a: DropTarget | null, b: DropTarget | null) =>
  a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

function aim(item: Dragged, point: Point) {
  const target = targetAt(item, point);
  const current = useSidebarDrag.getState().target;
  useSidebarDrag.setState({ item, point, target: sameTarget(current, target) ? current : target });
  return target;
}

/** Written on the rows themselves: a render of the whole list for this would drop frames. */
function markDragged(keys: ReadonlyArray<string>) {
  for (const row of document.querySelectorAll("[data-drag-source]"))
    row.removeAttribute("data-drag-source");
  document.documentElement.toggleAttribute("data-sidebar-drag", keys.length > 0);
  for (const key of keys)
    document
      .querySelector(`[data-thread-item="${CSS.escape(key)}"]`)
      ?.setAttribute("data-drag-source", "");
}

function begin(keys: ReadonlyArray<string>) {
  if (keys.join() !== draggedKeys.join()) markDragged(keys);
  draggedKeys = keys;
  if (scrollFrame === 0) scrollFrame = requestAnimationFrame(scrollNearEdges);
}

export function endSidebarDrag() {
  if (scrollFrame !== 0) cancelAnimationFrame(scrollFrame);
  scrollFrame = 0;
  if (draggedKeys.length > 0) markDragged([]);
  draggedKeys = [];
  if (useSidebarDrag.getState().item !== null)
    useSidebarDrag.setState({ item: null, target: null });
}

type DropHandler = (item: Dragged, target: DropTarget) => void;
let onDropped: DropHandler | null = null;

/** The mounted sidebar carries out drops, wherever the drag began. */
export function useDropHandler(handler: DropHandler) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's drop handler for drags that start in the chat list
  useLayoutEffect(() => {
    onDropped = handler;
    return () => {
      if (onDropped === handler) onDropped = null;
    };
  }, [handler]);
}

/**
 * Takes over a drag that began in Chats while it is over a captain or a section. False hands it
 * back to the chat list.
 */
export function moveChatDrag(
  threads: ReadonlyArray<Thread>,
  keys: ReadonlyArray<string>,
  point: Point,
): boolean {
  const item: Dragged = { kind: "threads", threads };
  const target = threads.length > 0 ? targetAt(item, point) : null;
  if (target === null || target.kind === "chats") {
    endSidebarDrag();
    return false;
  }
  begin(keys);
  aim(item, point);
  return true;
}

export function dropChatDrag(): boolean {
  const { item, target } = useSidebarDrag.getState();
  if (item === null) return false;
  endSidebarDrag();
  if (target) onDropped?.(item, target);
  return true;
}

/** Starts a drag on a captain, a section, or a thread above Chats. A plain click stays a click. */
export function startSidebarDrag(
  event: PointerEvent,
  options: {
    readonly item: () => Dragged;
    readonly keys: () => ReadonlyArray<string>;
    /** Threads that the composer accepts as context when the drag ends there. */
    readonly context?: () => {
      readonly refs: Parameters<typeof dropThreadContext>[1];
      readonly title: string;
    };
  },
) {
  if (!event.isPrimary || event.button !== 0) return;
  let item: Dragged | null = null;
  const outside = (point: Point) => {
    const bounds = viewport()?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  new SidebarPointerSensor({
    active: "sidebar",
    event,
    options: {
      distance: 6,
      onAttach: () => {},
      onFinish: () => {
        endThreadContextDrag();
        endSidebarDrag();
      },
      onMove: (point) => {
        if (item === null) return true;
        const context = outside(point) ? options.context?.() : undefined;
        if (context) {
          useSidebarDrag.setState({ item: null, target: null });
          moveThreadContextDrag(point, { title: context.title, count: context.refs.length });
        } else {
          endThreadContextDrag();
          aim(item, point);
        }
        return true;
      },
      onDrop: (point) => {
        if (item === null) return true;
        const context = outside(point) ? options.context?.() : undefined;
        if (context) dropThreadContext(point, context.refs);
        else {
          const target = aim(item, point);
          if (target) onDropped?.(item, target);
        }
        return true;
      },
    },
    onPending: () => {},
    onStart: () => {
      item = options.item();
      begin(options.keys());
    },
    onMove: () => {},
    onEnd: () => {},
    onCancel: () => {},
    onAbort: () => {},
  });
}

/** The card that follows the pointer. It says what a release would do. */
export function SidebarDragGhost(props: {
  readonly draw: (item: Dragged) => { readonly icon: ReactNode; readonly title: string };
  readonly describe: (item: Dragged, target: DropTarget) => string;
}) {
  const { item, target, point } = useSidebarDrag();
  if (item === null) return null;
  const { icon, title } = props.draw(item);
  const count = item.kind === "threads" ? item.threads.length : 1;
  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 left-0 z-[200] w-56"
      style={{ transform: `translate3d(${point.x + 10}px, ${point.y + 8}px, 0)` }}
    >
      {count > 1 ? (
        <div className="absolute inset-x-2 -bottom-1.5 h-full rounded-xl border bg-popover opacity-70" />
      ) : null}
      <div className="captain-ghost relative flex items-center gap-2.5 rounded-xl border bg-popover px-3 py-2 text-popover-foreground shadow-xl">
        {icon}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-sm" dir="auto">
            {count > 1 ? `${count} threads` : title}
          </span>
          <span
            className={
              target ? "block truncate text-primary text-xs" : "block text-muted-foreground text-xs"
            }
            dir="auto"
          >
            {target ? props.describe(item, target) : "Drop on a section or captain"}
          </span>
        </span>
      </div>
    </div>,
    document.body,
  );
}
