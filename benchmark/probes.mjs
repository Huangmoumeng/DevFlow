// Trusted code appended to verify-guest.mjs only for bench --verify.
// Never return payloads, cookies, exceptions or server-provided messages.
async function runAcceptance(caseId, restart) {
  const results = {};
  const begin = performance.now();
  const deadline = AbortSignal.timeout(35000);
  const assert = (ok) => {
    if (!ok) throw "value";
  };
  const same = (actual, expected) =>
    assert(JSON.stringify(actual) === JSON.stringify(expected));
  const ids = (rows) => rows.map((r) => r.id);
  const validId = (item) => assert(Number.isSafeInteger(item.id));
  async function test(key, fn) {
    try {
      deadline.throwIfAborted();
      await fn();
      results[key] = "pass";
    } catch (e) {
      results[key] =
        typeof e === "string"
          ? e
          : e?.name === "TimeoutError"
            ? "timeout"
            : "request";
    }
  }
  function client() {
    let cookie = "";
    async function call(method, path, body, status) {
      const res = await fetch("http://127.0.0.1:3001/api/" + path, {
        method,
        redirect: "manual",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(2500)]),
        headers: {
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (method === "POST" && path === "login" && res.status === 200) {
        const token = res.headers
          .getSetCookie()
          .find((c) => /;\s*HttpOnly(?:;|$)/i.test(c));
        assert(token);
        cookie = token.split(";")[0];
        assert(cookie.includes("="));
      }
      if (!(Array.isArray(status) ? status : [status]).includes(res.status)) {
        await res.body?.cancel();
        throw "http_" + res.status;
      }
      if (res.status === 204) return;
      let value;
      try {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          total += chunk.length;
          if (total > 262144) {
            await reader.cancel();
            throw "size";
          }
          chunks.push(chunk);
        }
        value = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        throw "json";
      }
      if (res.status >= 400)
        assert(
          typeof value.code === "string" && typeof value.message === "string",
        );
      return Array.isArray(status) ? { status: res.status, value } : value;
    }
    return {
      get: (p, s = 200) => call("GET", p, undefined, s),
      post: (p, b, s = 201) => call("POST", p, b, s),
      put: (p, b, s = 200) => call("PUT", p, b, s),
      patch: (p, b, s = 200) => call("PATCH", p, b, s),
      remove: (p, s = 204) => call("DELETE", p, undefined, s),
    };
  }
  const { get, post, put, remove } = client();
  const password = "DemoFixture!24";
  const login = async (username, tenant) => {
    const api = client();
    const user = await api.post("login", { username, password, tenant }, 200);
    validId(user);
    assert(user.username === username && !("password" in user));
    return { ...api, id: user.id };
  };
  async function race(a, b) {
    const pair = await Promise.allSettled([a, b]);
    const replies = pair.map((r) => {
      if (r.status !== "fulfilled") throw r.reason;
      return r.value;
    });
    assert(replies.filter((r) => r.status === 409).length === 1);
    return replies.findIndex((r) => r.status !== 409);
  }
  if (caseId === "B01") {
    const e = {
      direction: "expense",
      cents: 121,
      category: "food",
      date: "2024-02-29",
    };
    const list = "entries?month=2024-02",
      summary = "summary?month=2024-02";
    let a, b, c;
    await test("amount_date", async () => {
      for (const cents of [0, -1, 1.5])
        await post("entries", { ...e, cents }, 400);
      await post("entries", { ...e, date: "2023-02-29" }, 400);
    });
    await test("create", async () => {
      a = await post("entries", { ...e, note: " lunch " });
      b = await post("entries", { ...e, cents: 52, category: "tea" });
      c = await post("entries", {
        ...e,
        date: "2024-02-01",
        direction: "income",
        cents: 1000,
      });
      [a, b, c].forEach(validId);
      assert(a.note === "lunch" && a.cents === 121);
    });
    await test("filter_order", async () => {
      same(ids(await get(list)), [b.id, a.id, c.id]);
      same(ids(await get(list + "&category=food")), [a.id, c.id]);
      same(await get(list + "&category=foo"), []);
    });
    await test("totals", async () => {
      const s = await get(summary);
      same([s.income, s.expense, s.balance], [1000, 173, 827]);
      same(
        s.categories.map((r) => [r.category, r.cents]),
        [
          ["food", 121],
          ["tea", 52],
        ],
      );
    });
    await test("move_month", async () => {
      const updated = await put("entries/" + a.id, {
        ...e,
        date: "2024-03-01",
        cents: 200,
      });
      assert(updated.id === a.id && updated.cents === 200);
      const x = await get(summary),
        y = await get("summary?month=2024-03");
      same([x.expense, x.balance, y.expense, y.balance], [52, 948, 200, -200]);
    });
    await test("delete", async () => {
      await remove("entries/" + a.id);
      await remove("entries/" + a.id, 404);
      const s = await get("summary?month=2024-03");
      same([s.expense, s.balance, s.income, s.categories], [0, 0, 0, []]);
    });
    await test("restart", async () => {
      await restart();
      same(ids(await get(list)), [b.id, c.id]);
    });
  } else if (caseId === "B02") {
    const p = { sku: "LED-1", name: "Lamp", threshold: 2 };
    let product, path, moves;
    const move = (direction, quantity, status = 201) =>
      post(moves, { direction, quantity }, status);
    await test("sku", async () => {
      product = await post("products", p);
      validId(product);
      path = "products/" + product.id;
      moves = path + "/movements";
      assert(product.stock === 0);
      await post("products", p, 409);
      await post("products", { ...p, sku: "bad", threshold: -1 }, 400);
    });
    await test("paging", async () => {
      const all = [product.id];
      for (let i = 2; i <= 6; i++)
        all.push((await post("products", { ...p, sku: "LED-" + i })).id);
      const a = await get("products?q=led"),
        b = await get("products?q=LAMP&page=2");
      same(
        [
          a.total,
          a.page,
          a.pageSize,
          ids(a.items),
          b.page,
          b.total,
          ids(b.items),
        ],
        [6, 1, 5, all.slice(0, 5), 2, 6, all.slice(5)],
      );
      same((await get("products?page=3")).items, []);
    });
    await test("movement", async () => {
      await move("in", 0, 400);
      await move("out", 1, 409);
      const r = await move("in", 5);
      same(
        [r.product.stock, r.movement.stockAfter, r.movement.productId],
        [5, 5, product.id],
      );
      assert((await get("products?lowStock=true")).total === 5);
    });
    await test("atomic_stock", async () => {
      await race(move("out", 3, [201, 409]), move("out", 3, [201, 409]));
      const r = await get(path);
      same(
        [r.product.stock, r.movements.map((m) => m.stockAfter)],
        [2, [2, 5]],
      );
      assert((await get("products?lowStock=true")).total === 6);
    });
    await test("edit", async () => {
      await put(path, { ...p, stock: 55 }, 400);
      const r = await put(path, { ...p, name: "New" });
      same([r.id, r.name, r.stock], [product.id, "New", 2]);
    });
    await test("recent", async () => {
      for (let i = 0; i < 10; i++) await move("in", 1);
      const rows = (await get(path)).movements;
      same(
        rows.map((m) => m.stockAfter),
        [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
      );
      assert(
        rows.every(
          (m) =>
            m.direction === "in" &&
            Number.isFinite(Date.parse(m.createdAt)) &&
            m.createdAt.endsWith("Z"),
        ),
      );
    });
    await test("restart", async () => {
      await restart();
      assert((await get(path)).product.stock === 12);
    });
  } else if (caseId === "B03") {
    let a, b, c, team, task;
    await test("session", async () => {
      await get("me", 401);
      for (const username of ["alice", "bob", "chris"])
        await post("register", { username, password });
      await post("register", { username: "bob", password }, 409);
      await post("login", { username: "bob", password: "incorrect" }, 401);
      a = await login("alice");
      b = await login("bob");
      c = await login("chris");
      assert((await b.get("me")).id === b.id);
    });
    await test("members", async () => {
      const t = await a.post("teams", { name: "dev" });
      validId(t);
      team = "teams/" + t.id;
      assert(t.ownerId === a.id);
      await a.post(team + "/members", { username: "bob" });
      same(ids(await b.get(team + "/members")), [a.id, b.id]);
      await b.post(team + "/members", { username: "chris" }, 403);
      await c.get(team + "/tasks", 403);
      same(await c.get("teams"), []);
    });
    await test("owner", async () => {
      const draft = { assigneeId: b.id, title: "check" };
      await b.post(team + "/tasks", draft, 403);
      await a.post(team + "/tasks", { ...draft, assigneeId: c.id }, 400);
      const t = await a.post(team + "/tasks", draft);
      validId(t);
      task = "tasks/" + t.id;
      assert(t.state === "todo" && t.assigneeId === b.id);
      same(ids(await b.get(team + "/tasks?mine=true")), [t.id]);
      same(await a.get(team + "/tasks?mine=true"), []);
    });
    await test("transition", async () => {
      await a.patch(task + "/state", { state: "doing" }, 403);
      await b.patch(task + "/state", { state: "done" }, 409);
      assert(
        (await b.patch(task + "/state", { state: "doing" })).state === "doing",
      );
    });
    await test("reassign", async () => {
      await b.patch(task + "/assignee", { assigneeId: a.id }, 403);
      const t = await a.patch(task + "/assignee", { assigneeId: a.id });
      same([t.assigneeId, t.state], [a.id, "doing"]);
      await b.patch(task + "/state", { state: "done" }, 403);
      assert(
        (await a.patch(task + "/state", { state: "done" })).state === "done",
      );
    });
    await test("logout", async () => {
      await b.post("logout", undefined, 204);
      await b.get("me", 401);
      assert((await a.get("me")).id === a.id);
    });
    await test("restart", async () => {
      await restart();
      const fresh = await login("alice");
      const rows = await fresh.get(team + "/tasks?mine=true");
      assert(
        rows.length === 1 &&
          rows[0].state === "done" &&
          rows[0].assigneeId === a.id,
      );
    });
  } else if (caseId === "B04") {
    let a, b, first;
    const date = "2024-06-10",
      iso = (t) => date + "T" + t + ":00.000Z";
    const book = (roomId, start, end, status = 201) =>
      post(
        "bookings",
        { roomId, start: iso(start), end: iso(end), title: "meeting" },
        status,
      );
    const list = () => get("bookings?date=" + date + "&roomId=" + a);
    await test("rooms", async () => {
      a = (await post("rooms", { name: "Alpha" })).id;
      b = (await post("rooms", { name: "Beta" })).id;
      await post("rooms", { name: "Alpha" }, 409);
      same(ids(await get("rooms")), [a, b]);
    });
    await test("time", async () => {
      await book(a, "11:00", "11:00", 400);
      await book(a, "12:00", "11:00", 400);
      for (const end of [date + "T11:00:01.000Z", "2024-06-11T00:00:00.000Z"])
        await post(
          "bookings",
          { roomId: a, title: "invalid", start: iso("10:00"), end },
          400,
        );
    });
    await test("adjacent", async () => {
      first = await book(a, "09:00", "10:00");
      validId(first);
      assert(first.status === "active");
      await book(a, "10:00", "11:00");
      await book(a, "09:59", "10:01", 409);
    });
    await test("by_room", async () => {
      await book(b, "09:00", "10:00");
      same(
        (await list()).map((r) => [r.roomId, Date.parse(r.start)]),
        [
          [a, Date.parse(iso("09:00"))],
          [a, Date.parse(iso("10:00"))],
        ],
      );
    });
    await test("atomic_booking", async () => {
      await race(
        book(a, "12:00", "13:00", [201, 409]),
        book(a, "12:15", "13:15", [201, 409]),
      );
      assert((await list()).length === 3);
    });
    await test("cancel", async () => {
      const path = "bookings/" + first.id + "/cancel";
      assert((await post(path, undefined, 200)).status === "cancelled");
      await post(path, undefined, 409);
      await book(a, "09:00", "10:00");
      same(
        (await list()).map((r) => r.status),
        ["cancelled", "active", "active", "active"],
      );
    });
    await test("restart", async () => {
      await restart();
      assert((await list()).length === 4);
      await book(a, "09:00", "10:00", 409);
    });
  } else if (caseId === "B05") {
    let admin, customer, other, agents, foreign, path, ticket, winner, loser;
    await test("tenant_users", async () => {
      await get("tickets", 401);
      for (const tenant of ["alpha", "beta"])
        await post("tenants", { tenant, username: "admin", password });
      admin = await login("admin", "alpha");
      const add = (api, username, role) =>
        api.post("users", { username, password, role });
      await add(admin, "buyer", "customer");
      await add(admin, "peer", "customer");
      await add(admin, "agent1", "agent");
      await add(admin, "agent2", "agent");
      await add(await login("admin", "beta"), "agent1", "agent");
      customer = await login("buyer", "alpha");
      other = await login("peer", "alpha");
      agents = [await login("agent1", "alpha"), await login("agent2", "alpha")];
      foreign = await login("agent1", "beta");
      await customer.post(
        "users",
        { username: "extra", password, role: "agent" },
        403,
      );
    });
    await test("owner", async () => {
      const draft = { title: "problem", body: "details" };
      await admin.post("tickets", draft, 403);
      ticket = await customer.post("tickets", {
        ...draft,
        tenant: "beta",
        ownerId: other.id,
      });
      validId(ticket);
      path = "tickets/" + ticket.id;
      same(
        [ticket.ownerId, ticket.status, ticket.agentId],
        [customer.id, "open", null],
      );
      await other.get(path, 403);
      same(await other.get("tickets"), []);
      same(ids(await agents[0].get("tickets?status=open")), [ticket.id]);
    });
    await test("isolation", async () => {
      same(await foreign.get("tickets"), []);
      await foreign.get(path, 404);
      await foreign.post(path + "/messages", { body: "msg" }, 404);
      await foreign.post(path + "/claim", undefined, 404);
      assert((await customer.get(path)).ticket.status === "open");
    });
    await test("atomic_claim", async () => {
      const index = await race(
        ...agents.map((a) => a.post(path + "/claim", undefined, [200, 409])),
      );
      winner = agents[index];
      loser = agents[1 - index];
      const t = (await admin.get(path)).ticket;
      same([t.status, t.agentId], ["assigned", winner.id]);
      same(await loser.get("tickets"), []);
      await loser.get(path, 403);
      same(ids(await winner.get("tickets?status=assigned")), [ticket.id]);
    });
    await test("messages", async () => {
      await loser.post(path + "/messages", { body: "msg" }, 403);
      await customer.post(path + "/messages", { body: "question" });
      await winner.post(path + "/messages", { body: "answer" });
      same(
        (await admin.get(path)).messages.map((x) => [x.authorId, x.body]),
        [
          [customer.id, "question"],
          [winner.id, "answer"],
        ],
      );
    });
    await test("reopen", async () => {
      await customer.post(path + "/resolve", undefined, 403);
      const solved = await winner.post(path + "/resolve", undefined, 200);
      same([solved.status, solved.agentId], ["resolved", winner.id]);
      await customer.post(path + "/messages", { body: "closed" }, 409);
      await winner.post(path + "/reopen", undefined, 403);
      const ticket = await customer.post(path + "/reopen", undefined, 200);
      same([ticket.status, ticket.agentId], ["open", null]);
    });
    await test("restart", async () => {
      await restart();
      const fresh = await login("buyer", "alpha");
      const detail = await fresh.get(path);
      same(
        [
          detail.ticket.status,
          detail.ticket.agentId,
          detail.messages.map((m) => m.body),
        ],
        ["open", null, ["question", "answer"]],
      );
    });
  } else throw Error("Unknown benchmark case");
  return { results, ms: Math.round(performance.now() - begin) };
}
