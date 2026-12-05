import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z, ZodError } from "zod";
import { transact } from "@/lib/store";
import { currentUser } from "@/lib/service";
import { AppError, assertSameOrigin, canManage, canSee, requireManage } from "@/lib/permissions";
import { evaluateSeoPreflight, sanitizeSeoHtml, slugifyVi } from "@/lib/seo";
import type { SeoImage, SeoPost } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const seoImageSchema = z
  .object({
    id: z.string().regex(/^seo_[a-zA-Z0-9_-]{8,40}$/),
    name: z.string().min(1).max(160),
    contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
    sizeBytes: z.number().int().min(1).max(10_000_000),
    alt: z.string().max(260).default(""),
    uploadedById: z.string().min(1),
    uploadedAt: z.string().min(1),
    wpMediaId: z.number().int().positive().optional(),
    wpSourceUrl: z.string().max(1000).optional(),
    wpSiteId: z.string().max(80).optional(),
  })
  .strict();

const savePostSchema = z
  .object({
    id: z.string().max(80).optional(),
    version: z.number().int().optional(),
    title: z.string().trim().min(3, "Tiêu đề tối thiểu 3 ký tự.").max(200),
    slug: z.string().max(140).default(""),
    excerpt: z.string().max(600).default(""),
    contentHtml: z.string().max(200_000).default(""),
    seoTitle: z.string().max(160).default(""),
    metaDescription: z.string().max(320).default(""),
    focusKeyphrase: z.string().max(120).default(""),
    featuredImageId: z.string().nullable().default(null),
    images: z.array(seoImageSchema).max(40).default([]),
    categoryIds: z.array(z.number().int().positive()).max(10).default([]),
    tagNames: z.array(z.string().trim().max(60)).max(20).default([]),
    taskId: z.string().nullable().default(null),
    source: z.enum(["editor", "folder_html"]).default("editor"),
    submitForReview: z.boolean().default(false),
  })
  .strict();

function handleError(e: unknown) {
  if (e instanceof AppError)
    return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof ZodError)
    return NextResponse.json(
      { error: e.issues[0]?.message || "Dữ liệu bài viết SEO chưa hợp lệ." },
      { status: 400 },
    );
  return NextResponse.json(
    { error: "Chưa thể xử lý bài viết SEO. Vui lòng thử lại." },
    { status: 500 },
  );
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const body = await req.json();
    const action = String(body?.action || "");

    const result = await transact((s) => {
      const user = currentUser(s, req.cookies.get("mkt_session")?.value);
      s.seoPosts = s.seoPosts || [];

      if (action === "savePost") {
        const p = savePostSchema.parse(body.payload);
        if (p.source === "folder_html" && !canManage(user)) {
          throw new AppError("Chỉ quản trị viên mới được nhập thư mục HTML có sẵn.", 403);
        }
        if (p.taskId) {
          const linked = s.tasks.find((t) => t.id === p.taskId);
          if (!linked || !canSee(user, linked)) {
            throw new AppError("Không có quyền gắn bài viết vào công việc này.", 403);
          }
        }

        const cleanHtml = sanitizeSeoHtml(p.contentHtml);
        const cleanSlug = slugifyVi(p.slug || p.title);
        const now = new Date().toISOString();

        if (p.submitForReview) {
          const check = evaluateSeoPreflight({
            title: p.title,
            slug: cleanSlug,
            seoTitle: p.seoTitle,
            metaDescription: p.metaDescription,
            focusKeyphrase: p.focusKeyphrase,
            contentHtml: cleanHtml,
            featuredImageId: p.featuredImageId,
            images: p.images as SeoImage[],
          });
          if (check.hasBlockingBrandError) {
            throw new AppError(
              "Bài viết còn chứa số hotline cũ (039 593 2901) hoặc chi nhánh Bình Thạnh. Vui lòng sửa sang thông tin Long Thành trước khi gửi duyệt.",
              400,
            );
          }
        }

        if (p.id) {
          const existing = s.seoPosts.find((x) => x.id === p.id);
          if (!existing) throw new AppError("Không tìm thấy bài viết SEO.", 404);
          if (!canManage(user)) {
            if (existing.authorId !== user.id)
              throw new AppError("Bạn chỉ được chỉnh sửa bài viết của chính mình.", 403);
            if (!["draft", "changes"].includes(existing.status))
              throw new AppError(
                "Bài viết đang chờ duyệt hoặc đã xuất bản, không thể tự chỉnh sửa.",
                403,
              );
          }
          if (p.version !== undefined && existing.version !== p.version) {
            throw new AppError(
              "Bài viết vừa được cập nhật ở nơi khác. Hãy tải lại trước khi lưu.",
              409,
            );
          }

          existing.title = p.title;
          existing.slug = cleanSlug;
          existing.excerpt = p.excerpt.trim();
          existing.contentHtml = cleanHtml;
          existing.seoTitle = p.seoTitle.trim();
          existing.metaDescription = p.metaDescription.trim();
          existing.focusKeyphrase = p.focusKeyphrase.trim();
          existing.featuredImageId = p.featuredImageId;
          existing.images = p.images as SeoImage[];
          existing.categoryIds = p.categoryIds;
          existing.tagNames = p.tagNames.filter(Boolean);
          existing.taskId = p.taskId;
          if (p.submitForReview) {
            existing.status = "review";
            existing.reviewNote = "";
          }
          existing.updatedAt = now;
          existing.version++;

          if (p.submitForReview && existing.taskId) {
            const task = s.tasks.find((t) => t.id === existing.taskId);
            if (task && !["done", "paused"].includes(task.status)) {
              task.status = "review";
              task.progress = Math.max(task.progress, 90);
              task.updatedAt = now;
              task.version++;
            }
          }

          s.audit.unshift({
            id: randomUUID(),
            actor: user.name,
            message:
              (p.submitForReview
                ? "Gửi duyệt bài viết SEO "
                : "Cập nhật bài viết SEO ") +
              existing.id +
              ": " +
              existing.title,
            at: now,
            ...(existing.taskId ? { taskId: existing.taskId } : {}),
          });
          s.audit = s.audit.slice(0, 1000);
          return { ok: true, post: existing };
        }

        const created: SeoPost = {
          id: "SEO-" + randomUUID().slice(0, 8),
          title: p.title,
          slug: cleanSlug,
          excerpt: p.excerpt.trim(),
          contentHtml: cleanHtml,
          seoTitle: p.seoTitle.trim(),
          metaDescription: p.metaDescription.trim(),
          focusKeyphrase: p.focusKeyphrase.trim(),
          featuredImageId: p.featuredImageId,
          images: p.images as SeoImage[],
          categoryIds: p.categoryIds,
          tagNames: p.tagNames.filter(Boolean),
          taskId: p.taskId,
          status: p.submitForReview ? "review" : "draft",
          authorId: user.id,
          authorName: user.name,
          source: p.source,
          wpSiteId: null,
          wpPostId: null,
          wpPostUrl: "",
          wpStatus: null,
          publishedAt: null,
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
        s.seoPosts.unshift(created);

        if (p.submitForReview && created.taskId) {
          const task = s.tasks.find((t) => t.id === created.taskId);
          if (task && !["done", "paused"].includes(task.status)) {
            task.status = "review";
            task.progress = Math.max(task.progress, 90);
            task.updatedAt = now;
            task.version++;
          }
        }

        s.audit.unshift({
          id: randomUUID(),
          actor: user.name,
          message:
            (p.source === "folder_html"
              ? "Nhập bài SEO từ thư mục HTML "
              : p.submitForReview
                ? "Tạo & gửi duyệt bài SEO "
                : "Tạo bản nháp bài SEO ") +
            created.id +
            ": " +
            created.title,
          at: now,
          ...(created.taskId ? { taskId: created.taskId } : {}),
        });
        s.audit = s.audit.slice(0, 1000);
        return { ok: true, post: created };
      }

      if (action === "reviewPost") {
        requireManage(user);
        const p = z
          .object({
            id: z.string(),
            decision: z.enum(["approved", "changes"]),
            reviewNote: z.string().max(1000).default(""),
          })
          .strict()
          .parse(body.payload);

        const post = s.seoPosts.find((x) => x.id === p.id);
        if (!post) throw new AppError("Không tìm thấy bài viết SEO.", 404);
        if (p.decision === "changes" && !p.reviewNote.trim()) {
          throw new AppError("Vui lòng ghi rõ nội dung cần chỉnh sửa cho nhân viên.", 400);
        }
        const now = new Date().toISOString();
        post.status = p.decision;
        post.reviewNote = p.reviewNote.trim();
        post.updatedAt = now;
        post.version++;

        if (post.taskId) {
          const task = s.tasks.find((t) => t.id === post.taskId);
          if (task) {
            task.status = p.decision === "approved" ? "doing" : "changes";
            if (p.decision === "approved") task.publication = "approved";
            task.updatedAt = now;
            task.version++;
          }
        }

        s.audit.unshift({
          id: randomUUID(),
          actor: user.name,
          message:
            (p.decision === "approved"
              ? "Duyệt bài SEO "
              : "Yêu cầu sửa bài SEO ") +
            post.id +
            ": " +
            post.title,
          at: now,
          ...(post.taskId ? { taskId: post.taskId } : {}),
        });
        s.audit = s.audit.slice(0, 1000);
        return { ok: true, post };
      }

      if (action === "deletePost") {
        const p = z.object({ id: z.string() }).strict().parse(body.payload);
        const post = s.seoPosts.find((x) => x.id === p.id);
        if (!post) throw new AppError("Không tìm thấy bài viết SEO.", 404);
        if (!canManage(user)) {
          if (post.authorId !== user.id || post.status !== "draft") {
            throw new AppError("Bạn chỉ có thể xóa bản nháp của chính mình.", 403);
          }
        }
        s.seoPosts = s.seoPosts.filter((x) => x.id !== p.id);
        s.audit.unshift({
          id: randomUUID(),
          actor: user.name,
          message: `Xóa bài viết SEO ${post.id}: ${post.title}`,
          at: new Date().toISOString(),
        });
        s.audit = s.audit.slice(0, 1000);
        return { ok: true };
      }

      throw new AppError("Hành động bài viết SEO không được hỗ trợ.", 400);
    });

    return NextResponse.json(result);
  } catch (e) {
    return handleError(e);
  }
}
