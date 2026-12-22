import { check, find, integer, serve, text } from "./support.ts";
type Team = { id: number; name: string; ownerId: number; members: number[] };
type Task = {
  id: number;
  teamId: number;
  title: string;
  assigneeId: number;
  state: string;
};
serve(
  { teams: [] as Team[], tasks: [] as Task[] },
  (
    { teams, tasks },
    { me, create, users, method, path, parts: [kind, id, action], body: b, q },
  ) => {
    if (path === "register" && method === "POST") return create("member");
    const uid = me().id;
    const brief = ({ id, ownerId, name }: Team) => ({ id, ownerId, name });
    if (path === "teams") {
      if (method === "GET")
        return teams.filter((t) => t.members.includes(uid)).map(brief);
      const team = {
        id: teams.length + 1,
        name: text(b.name),
        ownerId: uid,
        members: [uid],
      };
      teams.push(team);
      return brief(team);
    }
    if (kind === "teams") {
      const team = find(teams, id);
      check(team.members.includes(uid), 403);
      if (method === "GET")
        return action === "members"
          ? users.filter((u) => team.members.includes(u.id))
          : tasks.filter(
              (t) =>
                t.teamId === team.id &&
                (q.get("mine") !== "true" || t.assigneeId === uid),
            );
      check(team.ownerId === uid, 403);
      if (action === "members") {
        const user = users.find((u) => u.username === b.username);
        check(user, 404);
        check(!team.members.includes(user.id), 409);
        team.members.push(user.id);
        return user;
      }
      const assigneeId = integer(b.assigneeId);
      check(team.members.includes(assigneeId));
      const task = {
        id: tasks.length + 1,
        title: text(b.title),
        state: "todo",
        teamId: team.id,
        assigneeId,
      };
      tasks.push(task);
      return task;
    }
    check(kind === "tasks" && method === "PATCH", 404);
    const task = find(tasks, id),
      team = find(teams, task.teamId);
    if (action === "assignee") {
      check(team.ownerId === uid, 403);
      check(team.members.includes(integer(b.assigneeId)));
      task.assigneeId = integer(b.assigneeId);
    } else {
      check(task.assigneeId === uid, 403);
      const next = task.state === "todo" ? "doing" : "done";
      check(task.state !== "done" && b.state === next, 409);
      task.state = next;
    }
    return task;
  },
);
