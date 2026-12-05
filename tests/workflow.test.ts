import test from "node:test";
import assert from "node:assert/strict";
import { seedTasks, ensureRecurring } from "../lib/seed";
import { mutate, snapshot, currentUser } from "../lib/service";
import {
  addDays,
  vietnamDate,
  weekStart,
  weeklyRotation,
} from "../lib/calendar";
import { tokenHash } from "../lib/security";
import { hasAcknowledged, matchesWorkFilter } from "../lib/task-receipt";
import type { State, User } from "../lib/types";
const owner: User = {
  id: "owner",
  name: "Owner",
  role: "owner",
  email: "owner@example.test",
  active: true,
  passwordHash: "unused",
};
const manager: User = { ...owner, id: "manager", role: "manager" };
const employee: User = { ...owner, id: "employee", role: "employee" };
function state(): State {
  return {
    schemaVersion: 1,
    users: [{ ...owner }, { ...manager }, { ...employee }],
    tasks: seedTasks(),
    sessions: [],
    attempts: {},
    audit: [],
    readNotifications: {},
    settings: { reminderTime: "10:00", timezone: "Asia/Ho_Chi_Minh" },
  };
}
function update(
  s: State,
  u: User,
  id: string,
  patch: object,
  version = s.tasks.find((t) => t.id === id)!.version,
) {
  mutate(s, u, { action: "updateTask", payload: { id, patch, version } });
}
test("VD05 merged into VD01; no imported post is marked published", () => {
  const s = state();
  assert.ok(!s.tasks.some((t) => t.id === "VD05"));
  assert.match(
    s.tasks.find((t) => t.id === "VD01")!.history!.join(" "),
    /VD05/,
  );
  assert.ok(s.tasks.every((t) => t.publication !== "published"));
});

function acknowledge(
  s: State,
  u: User,
  id = "VD01",
  version = s.tasks.find((t) => t.id === id)!.version,
) {
  mutate(s, u, { action: "acknowledgeTask", payload: { id, version } });
}

test("receipt is explicit, persisted, idempotent and visible to managers independently of progress", () => {
  const s = state();
  update(s, owner, "VD01", {
    assignee: employee.id,
    dueDate: vietnamDate(),
    status: "todo",
    progress: 0,
  });
  const t = s.tasks.find((t) => t.id === "VD01")!;
  assert.equal(hasAcknowledged(t), false);
  acknowledge(s, employee);
  assert.equal(t.acknowledgedBy, employee.id);
  assert.ok(t.acknowledgedAt);
  assert.equal(t.status, "todo");
  assert.equal(t.progress, 0);
  const version = t.version,
    count = s.audit.length;
  acknowledge(s, employee);
  assert.equal(t.version, version);
  assert.equal(s.audit.length, count);
  const reload = JSON.parse(JSON.stringify(s)) as State;
  const view = snapshot(reload, manager, "local", true);
  assert.equal(
    view.tasks.find((t) => t.id === "VD01")!.acknowledgedAt,
    t.acknowledgedAt,
  );
  const notification = view.notifications.find(
    (n) => n.title === "Nhân viên đã nhận việc",
  )!;
  assert.ok(notification);
  mutate(s, manager, {
    action: "readNotifications",
    payload: { ids: [notification.id] },
  });
  update(s, employee, t.id, { status: "doing", progress: 15 });
  assert.ok(
    snapshot(s, manager, "local", true).notifications.find(
      (n) => n.id === notification.id,
    )?.read,
  );
});

test("receipt cannot be forged by manager, another assignee or a stale assignment", () => {
  const s = state();
  update(s, owner, "VD01", {
    assignee: employee.id,
    dueDate: vietnamDate(),
    status: "todo",
  });
  const t = s.tasks.find((t) => t.id === "VD01")!;
  assert.throws(() => acknowledge(s, owner), { status: 403 });
  assert.throws(() => acknowledge(s, manager), { status: 403 });
  assert.throws(() =>
    update(s, owner, t.id, {
      acknowledgedAt: new Date().toISOString(),
      acknowledgedBy: employee.id,
    }),
  );
  const stale = t.version;
  update(s, owner, t.id, { assignee: manager.id });
  assert.throws(() => acknowledge(s, employee, t.id, stale), { status: 404 });
  update(s, owner, t.id, { assignee: employee.id });
  assert.throws(() => acknowledge(s, employee, t.id, stale), { status: 409 });
  acknowledge(s, employee);
  update(s, owner, t.id, { title: "Bổ sung hướng dẫn" });
  assert.ok(hasAcknowledged(t));
  update(s, owner, t.id, { assignee: null });
  assert.equal(t.acknowledgedAt, null);
  assert.equal(t.acknowledgedBy, null);
  update(s, owner, t.id, { assignee: employee.id });
  assert.equal(hasAcknowledged(t), false);
});

test("closed, paused, archived and future-week tasks cannot be acknowledged", () => {
  for (const patch of [
    { status: "done" },
    { status: "paused" },
    { archived: true },
    { dueDate: addDays(weekStart(vietnamDate()), 8) },
  ]) {
    const s = state();
    update(s, owner, "VD01", {
      assignee: employee.id,
      dueDate: vietnamDate(),
      status: "todo",
      ...patch,
    });
    assert.throws(() => acknowledge(s, employee));
    assert.equal(hasAcknowledged(s.tasks.find((t) => t.id === "VD01")!), false);
  }
});

test("dispatch filters separate unassigned, unconfirmed and confirmed work without treating legacy progress as receipt", () => {
  const s = state(),
    t = s.tasks.find((t) => t.id === "VD01")!,
    today = vietnamDate();
  update(s, owner, t.id, {
    assignee: null,
    status: "doing",
    progress: 50,
    dueDate: addDays(today, -1),
  });
  assert.ok(matchesWorkFilter(t, "unassigned", today));
  assert.equal(matchesWorkFilter(t, "unacknowledged", today), false);
  update(s, owner, t.id, { assignee: employee.id, dueDate: today });
  assert.ok(matchesWorkFilter(t, "unacknowledged", today));
  assert.equal(matchesWorkFilter(t, "overdue", today), false);
  acknowledge(s, employee);
  assert.ok(matchesWorkFilter(t, "acknowledged", today));
  assert.equal(matchesWorkFilter(t, "unacknowledged", today), false);
  update(s, owner, t.id, { status: "done" });
  assert.equal(matchesWorkFilter(t, "acknowledged", today), false);
  assert.ok(hasAcknowledged(t));
});
test("Vietnam midnight, Monday weeks and rotation cover eleven platforms", () => {
  assert.equal(vietnamDate(new Date("2026-11-24T18:00Z")), "2026-11-25");
  assert.equal(weekStart("2026-11-29"), "2026-11-23");
  const seen = new Set<string>();
  for (let i = 0; i < 11; i++) {
    const week = weeklyRotation(addDays("2026-11-23", i * 7));
    assert.equal(new Set(week).size, 3);
    week.forEach((p) => seen.add(p));
  }
  assert.equal(seen.size, 11);
});
test("recurring generation is idempotent and preserves unfinished work", () => {
  const s = state();
  const date = new Date("2026-11-25T03:00Z");
  ensureRecurring(s, date);
  ensureRecurring(s, date);
  assert.equal(s.tasks.filter((t) => t.week === "2026-11-23").length, 3);
  assert.equal(s.tasks.filter((t) => t.id === "DK01-2026-11-25").length, 1);
  ensureRecurring(s, new Date("2026-12-01T03:00Z"));
  assert.ok(
    s.tasks.find((t) => t.id === "DK01-2026-11-25") &&
      !s.tasks.find((t) => t.id === "DK01-2026-11-25")!.archived,
  );
});
test("employee only sees assigned work in current week and requires screenshot + link for review/done", () => {
  const s = state();
  const thisWeek = weekStart(vietnamDate());
  update(s, manager, "VD01", {
    assignee: employee.id,
    dueDate: addDays(thisWeek, 2),
  });
  // Assign another task in NEXT week -> employee must NOT see it
  update(s, manager, "VD03", {
    assignee: employee.id,
    dueDate: addDays(thisWeek, 9),
  });
  assert.throws(() => update(s, employee, "VD02", { progress: 50 }), {
    status: 404,
  });
  assert.throws(() => update(s, employee, "VD03", { progress: 50 }), {
    status: 404,
  });
  for (const patch of [
    { assignee: manager.id },
    { publication: "approved" },
    { status: "done" },
    { title: "Changed" },
  ])
    assert.throws(() => update(s, employee, "VD01", patch), { status: 403 });
  update(s, employee, "VD01", { status: "doing", progress: 55 });
  assert.equal(s.tasks.find((t) => t.id === "VD01")!.progress, 55);
  // Submitting review without screenshot or URL must fail
  assert.throws(() => update(s, employee, "VD01", { status: "review" }), {
    status: 400,
  });
  // Attach proof image & URL -> now review succeeds
  s.tasks.find((t) => t.id === "VD01")!.proofImage = {
    url: "/api/assets/proof-VD01-test.png",
    name: "proof-VD01-test.png",
    uploadedAt: new Date().toISOString(),
  };
  assert.throws(() => update(s, employee, "VD01", { status: "review" }), {
    status: 400,
  });
  update(s, employee, "VD01", {
    status: "review",
    publishedUrl: "https://www.facebook.com/saoviet/posts/123",
  });
  const view = snapshot(s, employee, "local", true);
  assert.deepEqual(
    view.tasks.map((t) => t.id),
    ["VD01"],
  );
  assert.equal(view.users.length, 1);
  assert.equal(view.build.length, 0);
  assert.ok(!JSON.stringify(view).includes("passwordHash"));
});
test("manager can assign and accept work without proof but cannot manage accounts or reminder settings", () => {
  const s = state();
  const thisWeek = weekStart(vietnamDate());
  update(s, manager, "VD01", {
    assignee: employee.id,
    dueDate: addDays(thisWeek, 1),
  });
  update(s, manager, "VD01", {
    status: "done",
  });
  assert.equal(s.tasks.find((t) => t.id === "VD01")!.progress, 100);
  for (const action of ["createUser", "updateUser", "settings"])
    assert.throws(() => mutate(s, manager, { action, payload: {} }), {
      status: 403,
    });
  assert.throws(() => update(s, employee, "VD01", { progress: 30 }), {
    status: 403,
  });
  assert.throws(
    () =>
      mutate(s, employee, {
        action: "createTask",
        payload: { title: "Forbidden" },
      }),
    { status: 403 },
  );
});
test("owner and manager can edit completed assignments without proof; publishing still requires a URL", () => {
  for (const actor of [owner, manager]) {
    const s = state();
    update(s, actor, "VD01", { status: "doing" });
    update(s, actor, "VD01", { status: "review" });
    update(s, actor, "VD01", { status: "done" });
    update(s, actor, "VD01", {
      assignee: employee.id,
      dueDate: vietnamDate(),
      status: "done",
      publishedUrl: "",
    });
    assert.equal(s.tasks.find((t) => t.id === "VD01")!.assignee, employee.id);
    assert.throws(
      () => update(s, actor, "VD01", { publication: "published" }),
      { status: 400 },
    );
    assert.equal(
      s.tasks.find((t) => t.id === "VD01")!.publication,
      "delivered",
    );
  }
});
test("optimistic version prevents overwriting newer changes", () => {
  const s = state();
  update(s, owner, "VD01", { progress: 95 }, 1);
  assert.throws(() => update(s, owner, "VD01", { progress: 80 }, 1), {
    status: 409,
  });
  assert.equal(s.tasks.find((t) => t.id === "VD01")!.progress, 95);
});
test("comments preserve an open edit version; archived work cannot be changed by employees", () => {
  const s = state();
  const thisWeek = weekStart(vietnamDate());
  update(s, owner, "VD01", {
    assignee: employee.id,
    dueDate: addDays(thisWeek, 1),
  });
  s.tasks.find((t) => t.id === "VD01")!.proofImage = {
    url: "/api/assets/proof-VD01-c.png",
    name: "proof-VD01-c.png",
    uploadedAt: new Date().toISOString(),
  };
  const version = s.tasks.find((t) => t.id === "VD01")!.version;
  mutate(s, employee, {
    action: "comment",
    payload: { id: "VD01", body: "Ready for review" },
  });
  update(
    s,
    employee,
    "VD01",
    {
      status: "review",
      publishedUrl: "https://www.facebook.com/saoviet/posts/99",
    },
    version,
  );
  assert.equal(s.tasks.find((t) => t.id === "VD01")!.comments.length, 1);
  update(s, owner, "VD01", { archived: true });
  assert.throws(() => update(s, employee, "VD01", { progress: 20 }), {
    status: 403,
  });
});
test("social slots reject duplicate platforms, unapproved publishing and mismatched URLs", () => {
  const s = state();
  ensureRecurring(s, new Date("2026-11-25T03:00Z"));
  const [a, b] = s.tasks.filter((t) => t.week === "2026-11-23");
  assert.throws(() => update(s, owner, a.id, { platform: b.platform }));
  assert.throws(() => update(s, owner, a.id, { archived: true }));
  assert.throws(() =>
    update(s, owner, a.id, {
      publication: "published",
      publishedUrl: "https://hashnode.com/post/test",
    }),
  );
  update(s, owner, a.id, { publication: "approved" });
  assert.throws(() => update(s, owner, a.id, { publication: "published" }));
  assert.throws(() =>
    update(s, owner, a.id, {
      publication: "published",
      publishedUrl: "https://evilhashnode.com/test",
    }),
  );
  update(s, owner, a.id, {
    publication: "published",
    publishedUrl: "https://hashnode.com/post/test",
  });
  assert.ok(a.publishedAt);
});
test("legacy archived social slots can be edited, restored and assigned without losing weekly slots", () => {
  for (const actor of [owner, manager]) {
    const s = state();
    ensureRecurring(s);
    const slots = s.tasks.filter((t) => t.week === weekStart(vietnamDate()));
    const a = slots[0];
    a.archived = true;
    update(s, actor, a.id, { title: "Nội dung social mới" });
    assert.equal(a.title, "Nội dung social mới");
    assert.equal(a.archived, true);
    update(s, actor, a.id, { archived: false });
    assert.equal(a.archived, false);
    a.archived = true;
    update(s, actor, a.id, { assignee: employee.id, status: "doing" });
    assert.equal(a.archived, false);
    assert.ok(
      snapshot(s, employee, "local", false).tasks.some(
        (t) => t.id === a.id && !t.archived,
      ),
    );
    update(s, employee, a.id, { progress: 25 });
    assert.equal(a.progress, 25);
    assert.throws(() => update(s, actor, a.id, { archived: true }));
    assert.throws(() =>
      update(s, actor, a.id, { platform: slots[1].platform }),
    );
    update(s, actor, a.id, { status: "paused" });
    ensureRecurring(s);
    assert.equal(s.tasks.filter((t) => t.week === a.week).length, 3);
  }
});

test("locking an account revokes its existing session; owner cannot be demoted", () => {
  const s = state();
  s.sessions.push({
    hash: tokenHash("session-test"),
    userId: employee.id,
    expires: Date.now() + 10000,
  });
  assert.equal(currentUser(s, "session-test").id, employee.id);
  mutate(s, owner, {
    action: "updateUser",
    payload: { id: employee.id, active: false },
  });
  assert.throws(() => currentUser(s, "session-test"), { status: 401 });
  assert.throws(() =>
    mutate(s, owner, {
      action: "updateUser",
      payload: { id: owner.id, role: "employee" },
    }),
  );
  assert.throws(() => currentUser(s, undefined), { status: 401 });
});
test("media folder upload task can be assigned with deadline and requires uploaded file before review/done", () => {
  const s = state();
  const thisWeek = weekStart(vietnamDate());
  mutate(s, owner, {
    action: "createTask",
    payload: {
      title: "Upload hình ảnh đẹp Tháng 11/2026",
      description: "Upload ảnh và video lớp học",
      channel: "Kho Media",
      assignee: employee.id,
      dueDate: addDays(thisWeek, 3),
      priority: "high",
      mediaFolder: { year: 2026, month: 11 },
    },
  });
  const mediaTask = s.tasks[0];
  assert.equal(mediaTask.channel, "Kho Media");
  assert.deepEqual(mediaTask.mediaFolder, { year: 2026, month: 11 });
  // Cannot submit review when folder is empty
  assert.throws(() => update(s, employee, mediaTask.id, { status: "review" }), {
    status: 400,
  });
  // Add an uploaded image to 2026/11 -> now review & done succeed without publishedUrl
  s.mediaItems = [
    {
      id: "md_test123456",
      year: 2026,
      month: 11,
      kind: "images",
      name: "lop-hoc-dep.jpg",
      contentType: "image/jpeg",
      sizeBytes: 245000,
      chunkCount: 1,
      uploadedBy: employee.name,
      uploadedById: employee.id,
      uploadedAt: new Date().toISOString(),
    },
  ];
  update(s, employee, mediaTask.id, { status: "review", progress: 90 });
  update(s, manager, mediaTask.id, { status: "done" });
  assert.equal(s.tasks[0].status, "done");
});

test("trash preserves work and proof, hides it from employees and restores exact assignment", () => {
  const s = state();
  update(s, owner, "VD01", {
    assignee: employee.id,
    dueDate: vietnamDate(),
    status: "doing",
    progress: 35,
  });
  const t = s.tasks.find((t) => t.id === "VD01")!;
  t.proofImage = {
    name: "test.png",
    url: "/api/assets/test.png",
    uploadedAt: new Date().toISOString(),
  };
  acknowledge(s, employee);
  const original = structuredClone(t);
  mutate(s, manager, {
    action: "trashTask",
    payload: { id: t.id, version: t.version },
  });
  assert.ok(t.deletedAt);
  assert.equal(t.deletedBy, manager.id);
  assert.equal(
    snapshot(s, employee, "local", true).tasks.some((x) => x.id === t.id),
    false,
  );
  assert.equal(snapshot(s, employee, "local", true).trashTasks.length, 0);
  assert.ok(
    snapshot(s, owner, "local", true).trashTasks.some((x) => x.id === t.id),
  );
  assert.throws(() => update(s, owner, t.id, { title: "Overwrite deleted" }), {
    status: 404,
  });
  assert.throws(() => acknowledge(s, employee), { status: 404 });
  assert.throws(
    () =>
      mutate(s, employee, {
        action: "comment",
        payload: { id: t.id, body: "Not allowed" },
      }),
    { status: 404 },
  );
  mutate(s, manager, {
    action: "restoreTask",
    payload: { id: t.id, version: t.version },
  });
  assert.equal(t.deletedAt, null);
  assert.deepEqual(t.proofImage, original.proofImage);
  assert.equal(t.assignee, original.assignee);
  assert.equal(t.progress, original.progress);
  assert.equal(t.acknowledgedAt, original.acknowledgedAt);
  assert.ok(
    snapshot(s, employee, "local", true).tasks.some((x) => x.id === t.id),
  );
});

test("trash and restore enforce manager permission, version and weekly-slot protection", () => {
  const s = state();
  ensureRecurring(s);
  const t = s.tasks.find((t) => t.id === "VD01")!;
  for (const action of ["trashTask", "restoreTask"])
    assert.throws(
      () =>
        mutate(s, employee, {
          action,
          payload: { id: t.id, version: t.version },
        }),
      { status: 403 },
    );
  assert.throws(
    () =>
      mutate(s, owner, {
        action: "trashTask",
        payload: { id: t.id, version: 0 },
      }),
    { status: 409 },
  );
  const weekly = s.tasks.find((t) => t.week)!;
  assert.throws(() =>
    mutate(s, owner, {
      action: "trashTask",
      payload: { id: weekly.id, version: weekly.version },
    }),
  );
  const archived = s.tasks.find((t) => t.archived && !t.week)!;
  mutate(s, owner, {
    action: "trashTask",
    payload: { id: archived.id, version: archived.version },
  });
  mutate(s, owner, {
    action: "restoreTask",
    payload: { id: archived.id, version: archived.version },
  });
  assert.equal(archived.archived, true);
});

function batch(
  s: State,
  u: User,
  tasks: { id: string; version: number }[],
  assignee = employee.id,
  dueDate?: string,
) {
  mutate(s, u, {
    action: "bulkAssign",
    payload: { tasks, assignee, ...(dueDate ? { dueDate } : {}) },
  });
}

test("bulk assignment atomically updates dates and resets only reassigned receipts", () => {
  const s = state();
  for (const id of ["VD01", "VD02"])
    update(s, owner, id, {
      assignee: employee.id,
      status: "todo",
      dueDate: vietnamDate(),
    });
  acknowledge(s, employee, "VD01");
  const original = s.tasks.find((t) => t.id === "VD01")!.acknowledgedAt;
  const items = s.tasks
    .filter((t) => ["VD01", "VD02"].includes(t.id))
    .map(({ id, version }) => ({ id, version }));
  batch(s, manager, items, employee.id, vietnamDate());
  assert.equal(s.tasks.find((t) => t.id === "VD01")!.acknowledgedAt, original);
  const updated = s.tasks.filter((t) => ["VD01", "VD02"].includes(t.id));
  batch(
    s,
    owner,
    updated.map(({ id, version }) => ({ id, version })),
    manager.id,
  );
  for (const t of s.tasks.filter((t) => ["VD01", "VD02"].includes(t.id))) {
    assert.equal(t.assignee, manager.id);
    assert.equal(t.acknowledgedAt, null);
    assert.equal(t.dueDate, vietnamDate());
  }
});

test("bulk assignment rejects stale, deleted, closed and duplicate targets without partial changes", () => {
  for (const scenario of [
    "stale",
    "trash",
    "closed",
    "duplicate",
    "invalidDate",
    "locked",
    "employee",
    "limit",
  ]) {
    const s = state();
    for (const id of ["VD01", "VD02"]) update(s, owner, id, { status: "todo" });
    const tasks = s.tasks.filter((t) => ["VD01", "VD02"].includes(t.id));
    let items = tasks.map(({ id, version }) => ({ id, version }));
    if (scenario === "stale") items[1].version = 0;
    if (scenario === "trash") tasks[1].deletedAt = new Date().toISOString();
    if (scenario === "closed") tasks[1].status = "done";
    if (scenario === "duplicate") items = [items[0], items[0]];
    if (scenario === "limit")
      items = Array.from({ length: 26 }, () => items[0]);
    if (scenario === "locked")
      s.users.find((u) => u.id === employee.id)!.active = false;
    const before = structuredClone(s);
    assert.throws(() =>
      batch(
        s,
        scenario === "employee" ? employee : owner,
        items,
        employee.id,
        scenario === "invalidDate" ? "2026-02-31" : undefined,
      ),
    );
    assert.deepEqual(s, before, scenario);
  }
});
