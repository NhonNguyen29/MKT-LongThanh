import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { transact } from "@/lib/store";
import { currentUser } from "@/lib/service";
import { AppError, assertSameOrigin, canManage, canSee } from "@/lib/permissions";
import { database, databaseUrl } from "@/lib/database";
import type { SeoImage } from "@/lib/types";

export const runtime = "nodejs";

const MAX_IMAGE_BYTES = 3_800_000; // safely below Vercel 4.5 MB request limit
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function sanitizeName(raw: string, fallback: string) {
  return (
    raw
      .normalize("NFC")
      .replace(/[\\/:*?"<>|\r\n]+/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || fallback
  );
}

export async function loadSeoImageBuffer(imageId: string): Promise<Buffer> {
  if (databaseUrl()) {
    const res = await database().query(
      "SELECT body FROM saoviet_private.mkt_media_chunks WHERE media_id=$1 ORDER BY chunk_index ASC",
      [imageId],
    );
    if (!res.rows.length) {
      throw new AppError("Không tìm thấy dữ liệu ảnh SEO trong kho.", 404);
    }
    return Buffer.concat(res.rows.map((r) => r.body));
  }
  try {
    return await readFile(
      path.join(process.cwd(), ".local", "media", imageId, "0"),
    );
  } catch {
    throw new AppError("Không tìm thấy dữ liệu ảnh SEO cục bộ.", 404);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const form = await req.formData();
    const file = form.get("file");
    const alt = String(form.get("alt") || "").trim().slice(0, 240);
    const rawName = String(
      form.get("fileName") || (file instanceof File ? file.name : ""),
    );
    if (!(file instanceof Blob) || file.size === 0)
      throw new AppError("Vui lòng chọn tệp ảnh hợp lệ.", 400);
    if (file.size > MAX_IMAGE_BYTES)
      throw new AppError(
        "Mỗi ảnh SEO tối đa 3,8 MB (hệ thống tự nén trước khi gửi).",
        400,
      );

    const contentType = String(file.type || "").toLowerCase();
    if (!IMAGE_TYPES.has(contentType))
      throw new AppError("Chỉ hỗ trợ ảnh JPG, PNG, WebP hoặc GIF.", 400);

    const actor = await transact((s) => {
      const user = currentUser(s, req.cookies.get("mkt_session")?.value);
      return { id: user.id, name: user.name };
    });

    const id = "seo_" + randomUUID().replace(/-/g, "").slice(0, 16);
    const buf = Buffer.from(await file.arrayBuffer());

    if (databaseUrl()) {
      await database().query(
        "INSERT INTO saoviet_private.mkt_media_chunks(media_id, chunk_index, body) VALUES($1,0,$2) ON CONFLICT(media_id, chunk_index) DO UPDATE SET body=excluded.body",
        [id, buf],
      );
    } else {
      const dir = path.join(process.cwd(), ".local", "media", id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "0"), buf);
    }

    const image: SeoImage = {
      id,
      name: sanitizeName(rawName, `${id}.jpg`),
      contentType,
      sizeBytes: buf.length,
      alt: alt || sanitizeName(rawName.replace(/\.[^.]+$/, ""), ""),
      uploadedById: actor.id,
      uploadedAt: new Date().toISOString(),
    };

    return NextResponse.json({
      ok: true,
      image,
      url: `/api/seo/image?id=${id}`,
    });
  } catch (e) {
    if (e instanceof AppError)
      return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json(
      { error: "Chưa thể tải ảnh SEO lên. Vui lòng thử lại." },
      { status: 500 },
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const id = String(req.nextUrl.searchParams.get("id") || "").trim();
    if (!/^seo_[a-zA-Z0-9_-]{8,40}$/.test(id))
      throw new AppError("Không tìm thấy ảnh.", 404);

    const meta = await transact((s) => {
      const user = currentUser(s, req.cookies.get("mkt_session")?.value);
      const post = (s.seoPosts || []).find((p) =>
        p.images.some((i) => i.id === id),
      );
      const found = post?.images.find((i) => i.id === id);
      if (post && !canManage(user)) {
        const ownsPost = post.authorId === user.id;
        const canSeeTask = Boolean(
          post.taskId &&
            s.tasks.some((t) => t.id === post.taskId && canSee(user, t)),
        );
        if (!ownsPost && !canSeeTask)
          throw new AppError("Không có quyền xem ảnh bài viết này.", 403);
      }
      return {
        name: found?.name || `${id}.jpg`,
        contentType: found?.contentType || "image/jpeg",
      };
    });

    const buf = await loadSeoImageBuffer(id);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": meta.contentType,
        "Content-Length": String(buf.length),
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof AppError)
      return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Không thể tải ảnh." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const id = String(req.nextUrl.searchParams.get("id") || "").trim();
    if (!/^seo_[a-zA-Z0-9_-]{8,40}$/.test(id))
      throw new AppError("Không tìm thấy ảnh.", 404);

    await transact((s) => {
      const user = currentUser(s, req.cookies.get("mkt_session")?.value);
      const post = (s.seoPosts || []).find((p) =>
        p.images.some((i) => i.id === id),
      );
      if (post && !canManage(user) && post.authorId !== user.id)
        throw new AppError("Bạn không có quyền xóa ảnh này.", 403);
    });

    if (databaseUrl()) {
      await database().query(
        "DELETE FROM saoviet_private.mkt_media_chunks WHERE media_id=$1",
        [id],
      );
    } else {
      await rm(path.join(process.cwd(), ".local", "media", id), {
        recursive: true,
        force: true,
      });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AppError)
      return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Chưa thể xóa ảnh." }, { status: 500 });
  }
}
