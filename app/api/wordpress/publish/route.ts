import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z, ZodError } from "zod";
import { transact } from "@/lib/store";
import { currentUser } from "@/lib/service";
import { AppError, assertSameOrigin, requireManage } from "@/lib/permissions";
import { publishSeoPostToWordPress } from "@/lib/wordpress";
import { loadSeoImageBuffer } from "@/app/api/seo/image/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const publishSchema = z
  .object({
    postId: z.string().min(1),
    wpSiteId: z.string().min(1),
    targetStatus: z.enum(["draft", "publish"]).default("draft"),
    categoryIds: z.array(z.number().int().positive()).max(10).optional(),
    tagNames: z.array(z.string().trim().max(60)).max(20).optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const p = publishSchema.parse(await req.json());

    // 1. Validate Admin auth & snapshot post + WP site before network IO
    const { site, post, actorName } = await transact((s) => {
      const user = currentUser(s, req.cookies.get("mkt_session")?.value);
      requireManage(user);
      const foundPost = (s.seoPosts || []).find((x) => x.id === p.postId);
      if (!foundPost) throw new AppError("Không tìm thấy bài viết SEO.", 404);
      const foundSite = (s.wpSites || []).find((x) => x.id === p.wpSiteId);
      if (!foundSite)
        throw new AppError("Chưa cấu hình hoặc không tìm thấy website WordPress đích.", 404);
      return {
        site: structuredClone(foundSite),
        post: structuredClone(foundPost),
        actorName: user.name,
      };
    });

    const catIds = p.categoryIds ?? post.categoryIds ?? [];
    const tags = p.tagNames ?? post.tagNames ?? [];

    // 2. Push images + post + Yoast SEO meta to WordPress REST API
    const published = await publishSeoPostToWordPress({
      site,
      post,
      targetStatus: p.targetStatus,
      categoryIds: catIds,
      tagNames: tags,
      loadImageBytes: loadSeoImageBuffer,
    });

    // 3. Persist updated WP metadata & sync linked Task
    const now = new Date().toISOString();
    const updatedPost = await transact((s) => {
      const target = (s.seoPosts || []).find((x) => x.id === post.id);
      if (!target) throw new AppError("Không tìm thấy bài viết để cập nhật.", 404);
      target.images = published.updatedImages;
      target.categoryIds = catIds;
      target.tagNames = tags;
      target.wpSiteId = site.id;
      target.wpPostId = published.wpPostId;
      target.wpPostUrl = published.wpPostUrl;
      target.wpStatus = published.wpStatus;
      if (published.wpStatus === "publish") {
        target.status = "published";
        target.publishedAt = target.publishedAt || now;
      } else if (target.status === "review" || target.status === "draft") {
        target.status = "approved";
      }
      target.updatedAt = now;
      target.version++;

      if (published.wpStatus === "publish" && target.taskId) {
        const task = s.tasks.find((t) => t.id === target.taskId);
        if (task) {
          task.publication = "published";
          task.publishedUrl = published.wpPostUrl;
          task.publishedAt = task.publishedAt || now;
          task.status = "done";
          task.progress = 100;
          task.updatedAt = now;
          task.version++;
        }
      }

      s.audit.unshift({
        id: randomUUID(),
        actor: actorName,
        message:
          (published.wpStatus === "publish"
            ? `Xuất bản bài SEO ${target.id} lên ${site.name}`
            : `Đẩy bản nháp bài SEO ${target.id} lên ${site.name}`) +
          ` (WP #${published.wpPostId})`,
        at: now,
        ...(target.taskId ? { taskId: target.taskId } : {}),
      });
      s.audit = s.audit.slice(0, 1000);
      return target;
    });

    return NextResponse.json({
      ok: true,
      post: updatedPost,
      wpPostId: published.wpPostId,
      wpPostUrl: published.wpPostUrl,
      wpStatus: published.wpStatus,
      yoastMetaConfirmed: published.yoastMetaConfirmed,
    });
  } catch (e) {
    if (e instanceof AppError)
      return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof ZodError)
      return NextResponse.json(
        { error: "Thông số xuất bản WordPress chưa hợp lệ." },
        { status: 400 },
      );
    return NextResponse.json(
      { error: "Chưa thể đẩy bài lên WordPress. Vui lòng thử lại." },
      { status: 500 },
    );
  }
}
