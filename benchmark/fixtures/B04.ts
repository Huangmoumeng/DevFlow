import { check, date, find, integer, serve, text } from "./support.ts";
type Booking = {
  id: number;
  roomId: number;
  title: string;
  start: string;
  end: string;
  status: string;
};
function minute(input: unknown) {
  const v = text(input);
  check(/T\d\d:\d\d:00(?:\.000)?Z$/.test(v) && Number.isFinite(Date.parse(v)));
  date(v.slice(0, 10));
  return new Date(v).toISOString();
}
serve(
  { rooms: [] as { id: number; name: string }[], bookings: [] as Booking[] },
  ({ rooms, bookings }, { method, parts: [kind, id], body: b, q }) => {
    if (kind === "rooms") {
      if (method === "GET") return rooms;
      const name = text(b.name);
      check(!rooms.some((r) => r.name === name), 409);
      const room = { id: rooms.length + 1, name };
      rooms.push(room);
      return room;
    }
    check(kind === "bookings", 404);
    if (method === "GET") {
      const day = date(text(q.get("date"))),
        room = q.has("roomId") ? find(rooms, q.get("roomId")!) : null;
      return bookings
        .filter(
          (x) => x.start.startsWith(day) && (!room || x.roomId === room.id),
        )
        .sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
    }
    if (id) {
      const booking = find(bookings, id);
      check(booking.status === "active", 409);
      booking.status = "cancelled";
      return booking;
    }
    const roomId = find(rooms, integer(b.roomId)).id,
      start = minute(b.start),
      end = minute(b.end);
    check(start < end && start.slice(0, 10) === end.slice(0, 10));
    check(
      !bookings.some(
        (x) =>
          x.roomId === roomId &&
          x.status === "active" &&
          x.start < end &&
          start < x.end,
      ),
      409,
    );
    const booking = {
      id: bookings.length + 1,
      roomId,
      start,
      end,
      title: text(b.title),
      status: "active",
    };
    bookings.push(booking);
    return booking;
  },
);
