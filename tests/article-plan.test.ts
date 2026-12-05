import test from "node:test";
import assert from "node:assert/strict";
import plan from "../data/ke-hoach-bai-viet-thang-12-2026.json";
import {
  buildPlanTasks,
  canAutoApprove,
  nextWorkday,
  rollOverdueDeadlines,
  type Plan,
} from "../lib/article-plan";
import { mutate } from "../lib/service";
import type { State, User } from "../lib/types";

const owner: User = {
  id: "owner",
  name: "Owner",
  role: "owner",
  email: "o@example.test",
  active: true,
  passwordHash: "x",
};
const huy: User = { ...owner, id: "huy", role: "employee" };
const p = plan as Plan;
const at = (iso: string) => new Date(iso);
function state(now = new Date()): State {
  return {
    schemaVersion: 1,
    users: [owner, huy],
    tasks: buildPlanTasks(p, huy.id, now),
    sessions: [],
    attempts: {},
    audit: [],
    readNotifications: {},
    settings: { reminderTime: "09:00", timezone: "Asia/Ho_Chi_Minh" },
  };
}

test("plan: 51 articles, 4 per day Mon–Sat, branches first, openings in December", () => {
  const items = p.items;
  assert.equal(items.length, 51);
  assert.deepEqual(
    items.slice(0, 14).map((i) => i.code),
    ["SV-001", ...Array.from({ length: 13 }, (_, k) => `CN-${String(k + 1).padStart(2, "0")}`)],
  );
  const perDay = new Map<string, number>();
  for (const i of items) perDay.set(i.publishDate, (perDay.get(i.publishDate) || 0) + 1);
  assert.equal(items[0].publishDate, "2026-12-05");
  for (const [d, n] of perDay) {
    assert.notEqual(new Date(d + "T00:00:00Z").getUTCDay(), 0, "no Sunday " + d);
    assert.ok(n <= 4);
  }
  for (const i of items) {
    assert.ok(i.openingDate > i.publishDate, i.code);
    assert.ok(i.openingDate <= "2026-12-31", i.code);
    assert.notEqual(new Date(i.openingDate + "T00:00:00Z").getUTCDay(), 0);
  }
  const tasks = buildPlanTasks(p, "huy");
  assert.equal(new Set(tasks.map((t) => t.id)).size, 51);
  for (const t of tasks) {
    assert.ok(t.title.length <= 180);
    assert.ok(t.description.length <= 5000);
    assert.match(t.description, /NGÀY KHAI GIẢNG GHI TRONG BÀI/);
    assert.doesNotMatch(t.description, /\u0000|\n\n\n/);
    // New hotline belongs to Long Thành only.
    if (t.articleCode?.startsWith("CN-") && t.articleCode !== "CN-12")
      assert.doesNotMatch(t.description, /0812 114 345/);
  }
  assert.match(
    tasks.find((t) => t.articleCode === "CN-12")!.description,
    /Hotline cơ sở Long Thành \(bắt buộc dùng\): 0812 114 345 · 0898 998 390/,
  );
});

test("auto-approve when screenshot and trungtamtinhoc.com link are present", () => {
  const s = state();
  const t = s.tasks.find((t) => t.id === "WEB-CN-01")!;
  t.proofImage = { url: "/api/proofs?id=1", name: "a.png", uploadedAt: "x" };
  t.publishedUrl = "https://trungtamtinhoc.com/lich-khai-giang-binh-thanh/";
  assert.ok(canAutoApprove(t));
  mutate(s, huy, {
    action: "updateTask",
    payload: { id: t.id, version: t.version, patch: { status: "review" } },
  });
  assert.equal(t.status, "done");
  assert.equal(t.publication, "published");
  assert.equal(t.progress, 100);
  assert.ok(t.publishedAt);
});

test("wrong domain stays in review; missing screenshot is rejected", () => {
  const s = state();
  const t = s.tasks.find((t) => t.id === "WEB-CN-02")!;
  t.proofImage = { url: "/api/proofs?id=1", name: "a.png", uploadedAt: "x" };
  t.publishedUrl = "https://blogdaytinhoc.com/bai-viet";
  mutate(s, huy, {
    action: "updateTask",
    payload: { id: t.id, version: t.version, patch: { status: "review" } },
  });
  assert.equal(t.status, "review");
  assert.equal(t.publication, "draft");
  const u = s.tasks.find((t) => t.id === "WEB-CN-03")!;
  u.publishedUrl = "https://trungtamtinhoc.com/x";
  assert.throws(() =>
    mutate(s, huy, {
      action: "updateTask",
      payload: { id: u.id, version: u.version, patch: { status: "review" } },
    }),
  );
});

test("carry-over after 20:30, Saturday rolls to Monday, review is not moved", () => {
  // Saturday 05/12 20:29 VN: nothing moves.
  const s = state();
  assert.equal(rollOverdueDeadlines(s, at("2026-12-05T13:29:00Z")), 0);
  s.tasks.find((t) => t.id === "WEB-SV-001")!.status = "review";
  // Saturday 05/12 20:31 VN: three open tasks move to Monday 07/12.
  assert.equal(rollOverdueDeadlines(s, at("2026-12-05T13:31:00Z")), 3);
  const moved = s.tasks.find((t) => t.id === "WEB-CN-01")!;
  assert.equal(moved.dueDate, "2026-12-07");
  assert.equal(moved.originalDueDate, "2026-12-05");
  assert.match(moved.comments.at(-1)!.body, /dồn sang ngày 07\/12/);
  assert.equal(s.tasks.find((t) => t.id === "WEB-SV-001")!.dueDate, "2026-12-05");
  assert.equal(s.tasks.filter((t) => t.dueDate === "2026-12-07").length, 7);
  // Idempotent within the same evening.
  assert.equal(rollOverdueDeadlines(s, at("2026-12-05T15:00:00Z")), 0);
  // Monday morning, a task still due last week moves to today.
  const old = s.tasks.find((t) => t.id === "WEB-CN-04")!;
  old.dueDate = "2026-12-03";
  rollOverdueDeadlines(s, at("2026-12-07T02:00:00Z"));
  assert.equal(old.dueDate, "2026-12-07");
  assert.equal(nextWorkday("2026-12-12"), "2026-12-14");
});
