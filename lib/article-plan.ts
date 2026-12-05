import { randomUUID } from "node:crypto";
import type { State, Task } from "./types";
import { addDays, vietnamDate } from "./calendar";

// Website article plan (Trung Tâm Sao Việt – trungtamtinhoc.com).
// Tasks created from the plan carry `deadlineTime` (e.g. "20:30").
export const ARTICLE_SITE_HOSTS = ["trungtamtinhoc.com"];

export const isPlanTask = (t: Task) =>
  t.channel === "SEO Website" && Boolean(t.deadlineTime);

export function isArticleSiteUrl(raw: string) {
  try {
    const url = new URL(raw.trim());
    return (
      url.protocol === "https:" &&
      ARTICLE_SITE_HOSTS.some(
        (h) => url.hostname === h || url.hostname.endsWith("." + h),
      )
    );
  } catch {
    return false;
  }
}

// Auto approval: screenshot uploaded + https link on the target website.
export function canAutoApprove(t: Task) {
  return (
    isPlanTask(t) &&
    Boolean(t.proofImage?.url) &&
    isArticleSiteUrl(t.publishedUrl || "")
  );
}

const clockVN = (now: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);

const isSunday = (d: string) => new Date(d + "T00:00:00Z").getUTCDay() === 0;

// Next working day (Monday–Saturday) strictly after `date`.
export function nextWorkday(date: string) {
  let d = addDays(date, 1);
  while (isSunday(d)) d = addDays(d, 1);
  return d;
}

const vn = (d: string) => d.slice(8, 10) + "/" + d.slice(5, 7);

// Unfinished plan tasks past their deadline move to the next working day.
// Tasks already sent for review are not moved.
export function rollOverdueDeadlines(state: State, now = new Date()) {
  const today = vietnamDate(now);
  const clock = clockVN(now);
  let moved = 0;
  for (const t of state.tasks) {
    if (!isPlanTask(t) || !t.dueDate || t.archived || t.deletedAt) continue;
    if (!["todo", "doing", "changes"].includes(t.status)) continue;
    const pastToday = clock >= t.deadlineTime!;
    const overdue = t.dueDate < today || (t.dueDate === today && pastToday);
    if (!overdue) continue;
    let target = pastToday ? nextWorkday(today) : today;
    if (isSunday(target)) target = nextWorkday(target);
    if (target <= t.dueDate) continue;
    const from = t.dueDate;
    t.originalDueDate ??= from;
    t.dueDate = target;
    t.updatedAt = now.toISOString();
    t.version++;
    const body = `Quá hạn ${t.deadlineTime} ngày ${vn(from)} – hệ thống tự động dồn sang ngày ${vn(target)} (hạn ${t.deadlineTime}).`;
    t.comments.push({
      id: randomUUID(),
      author: "Hệ thống",
      body,
      at: now.toISOString(),
    });
    state.audit.unshift({
      id: randomUUID(),
      actor: "Hệ thống",
      message: `Dồn hạn ${t.id}: ${t.title} (${vn(from)} → ${vn(target)})`,
      at: now.toISOString(),
      taskId: t.id,
    });
    moved++;
  }
  if (moved) state.audit = state.audit.slice(0, 1000);
  return moved;
}

export type PlanItem = {
  order: number;
  code: string;
  group: string;
  title: string;
  keyword: string;
  keywordsExtra: string;
  slug: string;
  priority: string;
  sourceUrl: string;
  note: string;
  seoTitle: string;
  metaDescription: string;
  h1: string;
  h2: string;
  h3: string;
  seoNote: string;
  publishDate: string;
  openingDate: string;
};
export type Plan = {
  site: string;
  siteName: string;
  deadlineTime: string;
  items: PlanItem[];
};

const WEEKDAY = ["Chủ nhật", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];
export const fullDate = (d: string) =>
  `${WEEKDAY[new Date(d + "T00:00:00Z").getUTCDay()]}, ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

// Plan notes that conflict with the owner's decision (no class code or
// branch confirmation needed; use the planned opening date) are dropped.
function cleanNote(note: string) {
  return note
    .replace(/\s*Cần xác nhận địa chỉ, số điện thoại và lịch trước khi đăng\.?/g, "")
    .replace(/Không xuất bản như lớp đang tuyển[^.]*\.?/g, "")
    .trim();
}

const SECTION = "\u0000";
// Only the Long Thành branch uses the new hotline.
const LONG_THANH_HOTLINE = "0812 114 345 · 0898 998 390";
const HOTLINE_NOTES: Record<string, string> = {
  "CN-12": `Hotline cơ sở Long Thành (bắt buộc dùng): ${LONG_THANH_HOTLINE}.`,
  "SV-001": `Hotline ${LONG_THANH_HOTLINE} chỉ ghi ở mục cơ sở Long Thành; các cơ sở khác giữ thông tin liên hệ riêng của từng cơ sở.`,
};
// "Rà soát" items are published like the others (owner decision).
const topicOf = (it: PlanItem) =>
  it.title.replace(/^Rà soát bài khai giảng:\s*/, "Khai giảng ");
export function planTaskDescription(plan: Plan, it: PlanItem) {
  const lines = [
    `Bài ${it.order}/${plan.items.length} · Mã ${it.code} · ${it.group} · Ưu tiên: ${it.priority}`,
    `Website: ${plan.siteName} – ${plan.site}`,
    `Hạn đăng: ${plan.deadlineTime} ${fullDate(it.publishDate)}`,
    `NGÀY KHAI GIẢNG GHI TRONG BÀI: ${fullDate(it.openingDate)}`,
    "(Không cần mã lớp; dùng ngày khai giảng trên.)",
    SECTION,
    `Chủ đề: ${topicOf(it)}`,
    `Keyword chính: ${it.keyword}`,
    it.keywordsExtra && `Keyword phụ: ${it.keywordsExtra}`,
    it.slug && `URL slug: ${it.slug}`,
    it.seoTitle && `SEO Title: ${it.seoTitle}`,
    it.metaDescription && `Meta Description: ${it.metaDescription}`,
    it.h1 && `H1: ${it.h1}`,
    it.h2 && `Dàn ý H2:\n${it.h2}`,
    it.h3 && `Dàn ý H3:\n${it.h3}`,
    it.seoNote && `Ghi chú SEO: ${it.seoNote}`,
    cleanNote(it.note) && `Ghi chú: ${cleanNote(it.note)}`,
    HOTLINE_NOTES[it.code] || "",
    it.sourceUrl && `Nguồn tham khảo: ${it.sourceUrl}`,
    SECTION,
    `HOÀN THÀNH: đăng bài lên ${plan.site} → tải ảnh chụp màn hình bài đã đăng → dán link bài (https://trungtamtinhoc.com/...) → bấm Gửi duyệt. Đủ ảnh + link đúng website thì hệ thống tự duyệt.`,
    `Chưa xong trước ${plan.deadlineTime}: việc tự dồn sang ngày làm việc kế tiếp (thứ 2 – thứ 7).`,
  ];
  // Empty optional fields evaluate to "" and are dropped; SECTION marks breaks.
  return lines
    .filter((l): l is string => typeof l === "string" && l !== "")
    .join("\n")
    .replaceAll(SECTION, "");
}

export function buildPlanTasks(plan: Plan, assignee: string, now = new Date()) {
  return plan.items.map((it): Task => {
    const title = `[Web] ${it.code} · ${topicOf(it)} · KG ${vn(it.openingDate)}`;
    return {
      id: "WEB-" + it.code,
      title: title.length > 180 ? title.slice(0, 177) + "…" : title,
      description: planTaskDescription(plan, it).slice(0, 5000),
      channel: "SEO Website",
      priority: ["Rất cao", "Cao"].includes(it.priority) ? "high" : "normal",
      status: "todo",
      publication: "draft",
      assignee,
      acknowledgedBy: null,
      acknowledgedAt: null,
      dueDate: it.publishDate,
      progress: 0,
      publishedUrl: "",
      publishedAt: null,
      updatedAt: now.toISOString(),
      version: 1,
      archived: false,
      comments: [],
      assignedWeek: null,
      proofImage: null,
      mediaFolder: null,
      deadlineTime: plan.deadlineTime,
      originalDueDate: null,
      articleCode: it.code,
      openingDate: it.openingDate,
    };
  });
}
