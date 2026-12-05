import { readFile } from "node:fs/promises";
import path from "node:path";
import { database } from "../lib/database";
import { buildPlanTasks, type Plan } from "../lib/article-plan";
import { enqueueEmail } from "../lib/email-events";
import { deliverEmails } from "../lib/email-delivery";
import { vietnamDate, weekStart } from "../lib/calendar";
import type { State } from "../lib/types";

// Creates one task per article from data/ke-hoach-bai-viet-thang-12-2026.json.
// Usage:
//   node --env-file=.env.production.local --env-file=.env.gmail.local --import tsx \
//     scripts/import-article-plan.ts --assignee=<email> [--apply]
// Without --apply it only prints what would be created. Re-runs skip tasks
// that already exist (ids WEB-<code>).
async function main() {
  const arg = (k: string) =>
    process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
  const apply = process.argv.includes("--apply");
  const email = (arg("assignee") || "").toLowerCase();
  if (!email) throw new Error("--assignee=<email> is required");
  const plan: Plan = JSON.parse(
    await readFile(
      path.join(process.cwd(), "data/ke-hoach-bai-viet-thang-12-2026.json"),
      "utf8",
    ),
  );
  const client = await database().connect();
  let emailIds: string[] = [];
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(19472511)");
    const row = await client.query(
      "SELECT body FROM saoviet_private.mkt_state WHERE id=1 FOR UPDATE",
    );
    const state: State | undefined = row.rows[0]?.body;
    if (!state) throw new Error("Database is not initialized");
    const user = state.users.find((u) => u.email === email && u.active);
    if (!user) throw new Error("Active user not found: " + email);
    const existing = new Set(state.tasks.map((t) => t.id));
    const fresh = buildPlanTasks(plan, user.id).filter(
      (t) => !existing.has(t.id),
    );
    for (const t of fresh)
      console.log(`${t.dueDate}  ${t.id.padEnd(11)} KG ${t.openingDate}  ${t.title}`);
    console.log(
      `${fresh.length} new task(s) for ${user.name}; ${plan.items.length - fresh.length} already present.`,
    );
    if (!apply || !fresh.length) {
      await client.query("ROLLBACK");
      if (!apply) console.log("Dry run only. Add --apply to write.");
      return;
    }
    state.tasks.unshift(...fresh);
    const now = new Date().toISOString();
    state.audit.unshift({
      id: crypto.randomUUID(),
      actor: "Hệ thống",
      message: `Giao ${fresh.length} bài viết website (kế hoạch khai giảng 12/2026) cho ${user.name}`,
      at: now,
    });
    // Assignment emails only for this week's tasks; later weeks are covered
    // by the daily reminder once they become visible to the employee.
    const week = weekStart(vietnamDate());
    emailIds = fresh
      .filter((t) => t.dueDate && weekStart(t.dueDate) === week)
      .map((t) =>
        enqueueEmail(state, {
          key: `assigned:${t.id}:${t.version}:${user.id}`,
          kind: "assigned",
          recipientId: user.id,
          taskId: t.id,
        }),
      );
    await client.query(
      "UPDATE saoviet_private.mkt_state SET body=$1 WHERE id=1",
      [JSON.stringify(state)],
    );
    await client.query("COMMIT");
    console.log(`Created ${fresh.length} task(s).`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (emailIds.length) console.log("Email:", await deliverEmails(emailIds));
  await database().end();
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
