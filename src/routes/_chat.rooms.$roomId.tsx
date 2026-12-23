import { createFileRoute } from "@tanstack/react-router";

import { RoomPage } from "../components/captains/RoomPage";

export const Route = createFileRoute("/_chat/rooms/$roomId")({ component: RoomRoute });

function RoomRoute() {
  const { roomId } = Route.useParams();
  // A draft belongs to its room, so each room starts a page of its own.
  return <RoomPage key={roomId} roomId={roomId} />;
}
