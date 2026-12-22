import { check, serve, text } from "./support.ts";
type Ticket = {
  id: number;
  ownerId: number;
  agentId: number | null;
  title: string;
  body: string;
  status: string;
  tenant: string;
};
type Message = { id: number; authorId: number; body: string; ticketId: number };
serve(
  { tickets: [] as Ticket[], messages: [] as Message[] },
  (
    { tickets, messages },
    { method, path, parts: [kind, id, action], me, users, create, body: b, q },
  ) => {
    if (path === "tenants") {
      const tenant = text(b.tenant);
      check(!users.some((u) => u.tenant === tenant), 409);
      return create("admin", tenant);
    }
    const { id: uid, role, tenant } = me();
    if (path === "users") {
      check(role === "admin", 403);
      check(b.role === "agent" || b.role === "customer");
      return create(b.role, tenant);
    }
    check(kind === "tickets", 404);
    const visible = (t: Ticket) =>
      t.tenant === tenant &&
      (role === "admin" ||
        t.ownerId === uid ||
        (role === "agent" && (t.status === "open" || t.agentId === uid)));
    const view = ({ tenant: _, ...t }: Ticket) => t;
    if (!id) {
      if (method === "GET") {
        const status = q.get("status");
        check(
          status === null || ["open", "assigned", "resolved"].includes(status),
        );
        return tickets
          .filter((t) => visible(t) && (!status || t.status === status))
          .reverse()
          .map(view);
      }
      check(role === "customer", 403);
      const t = {
        id: tickets.length + 1,
        title: text(b.title),
        body: text(b.body),
        tenant,
        ownerId: uid,
        agentId: null,
        status: "open",
      };
      tickets.push(t);
      return view(t);
    }
    const t = tickets.find((t) => t.id === Number(id) && t.tenant === tenant);
    check(t, 404);
    if (method === "GET") {
      check(visible(t), 403);
      return {
        ticket: view(t),
        messages: messages
          .filter((m) => m.ticketId === t.id)
          .map(({ ticketId: _, ...m }) => m),
      };
    }
    if (action === "claim") {
      check(role === "agent", 403);
      check(t.status === "open", 409);
      t.status = "assigned";
      t.agentId = uid;
    } else if (action === "messages") {
      check(t.ownerId === uid || t.agentId === uid, 403);
      check(t.status !== "resolved", 409);
      const msg = {
        id: messages.length + 1,
        authorId: uid,
        body: text(b.body),
      };
      messages.push({ ...msg, ticketId: t.id });
      return msg;
    } else if (action === "resolve") {
      check(t.agentId === uid, 403);
      check(t.status === "assigned", 409);
      t.status = "resolved";
    } else {
      check(t.ownerId === uid, 403);
      check(t.status === "resolved", 409);
      t.status = "open";
      t.agentId = null;
    }
    return view(t);
  },
);
