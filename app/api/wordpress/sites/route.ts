import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z, ZodError } from "zod";
import { transact } from "@/lib/store";
import { currentUser } from "@/lib/service";
import { AppError, assertSameOrigin, requireManage } from "@/lib/permissions";
import { encryptSecret } from "@/lib/security";
import { normalizeWpSiteUrl, testWpConnection } from "@/lib/wordpress";
import type { WpSite } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const saveSiteSchema = z
  .object({
    id: z.string().max(80).optional(),
    name: z.string().trim().min(2, "Tên website tối thiểu 2 ký tự.").max(100),
    url: z.string().trim().min(8).max(300),
    username: z.string().trim().min(1, "Vui lòng nhập tài khoản WordPress.").max(120),
    appPassword: z.string().trim().max(200).optional(),
    isDefault: z.boolean().default(false),
  })
  .strict();

function handleError(e: unknown) {
  if (e instanceof AppError)
    return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof ZodError)
    return NextResponse.json(
      { error: e.issues[0]?.message || "Thông tin cấu hình WordPress chưa hợp lệ." },
      { status: 400 },
    );
  return NextResponse.json(
    { error: "Chưa thể xử lý kết nối WordPress." },
    { status: 500 },
  );
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);

    const body = await req.json();
    const action = String(body?.action || "");

    if (action === "saveSite") {
      const p = saveSiteSchema.parse(body.payload);
      const cleanUrl = normalizeWpSiteUrl(p.url);
      const now = new Date().toISOString();

      const saved = await transact((s) => {
        const user = currentUser(s, req.cookies.get("mkt_session")?.value);
        requireManage(user);
        s.wpSites = s.wpSites || [];

        if (p.isDefault) {
          for (const x of s.wpSites) x.isDefault = false;
        }

        if (p.id) {
          const existing = s.wpSites.find((x) => x.id === p.id);
          if (!existing) throw new AppError("Không tìm thấy website WordPress.", 404);
          existing.name = p.name;
          existing.url = cleanUrl;
          existing.username = p.username;
          if (p.appPassword) {
            existing.encryptedAppPassword = encryptSecret(p.appPassword);
          }
          existing.isDefault = p.isDefault || s.wpSites.length === 1;
          existing.updatedAt = now;
          s.audit.unshift({
            id: randomUUID(),
            actor: user.name,
            message: `Cập nhật cấu hình WordPress: ${existing.name} (${existing.url})`,
            at: now,
          });
          s.audit = s.audit.slice(0, 1000);
          return existing;
        }

        if (!p.appPassword) {
          throw new AppError("Vui lòng nhập Mật khẩu ứng dụng (Application Password).", 400);
        }
        const site: WpSite = {
          id: "WP-" + randomUUID().slice(0, 8),
          name: p.name,
          url: cleanUrl,
          username: p.username,
          encryptedAppPassword: encryptSecret(p.appPassword),
          isDefault: p.isDefault || s.wpSites.length === 0,
          createdAt: now,
          updatedAt: now,
          lastTestedAt: null,
          lastTestOk: false,
        };
        s.wpSites.push(site);
        s.audit.unshift({
          id: randomUUID(),
          actor: user.name,
          message: `Thêm kết nối WordPress: ${site.name} (${site.url})`,
          at: now,
        });
        s.audit = s.audit.slice(0, 1000);
        return site;
      });

      return NextResponse.json({
        ok: true,
        site: {
          ...saved,
          encryptedAppPassword: undefined,
          hasPassword: true,
        },
      });
    }

    if (action === "deleteSite") {
      const p = z.object({ id: z.string() }).strict().parse(body.payload);
      await transact((s) => {
        const user = currentUser(s, req.cookies.get("mkt_session")?.value);
        requireManage(user);
        const found = (s.wpSites || []).find((x) => x.id === p.id);
        if (!found) throw new AppError("Không tìm thấy website WordPress.", 404);
        s.wpSites = (s.wpSites || []).filter((x) => x.id !== p.id);
        if (s.wpSites.length && !s.wpSites.some((x) => x.isDefault)) {
          s.wpSites[0].isDefault = true;
        }
        s.audit.unshift({
          id: randomUUID(),
          actor: user.name,
          message: `Xóa kết nối WordPress: ${found.name}`,
          at: new Date().toISOString(),
        });
        s.audit = s.audit.slice(0, 1000);
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "testSite") {
      const p = z.object({ id: z.string() }).strict().parse(body.payload);
      const site = await transact((s) => {
        const user = currentUser(s, req.cookies.get("mkt_session")?.value);
        requireManage(user);
        const found = (s.wpSites || []).find((x) => x.id === p.id);
        if (!found) throw new AppError("Không tìm thấy website WordPress.", 404);
        return structuredClone(found);
      });

      try {
        const info = await testWpConnection(site);
        await transact((s) => {
          const target = (s.wpSites || []).find((x) => x.id === site.id);
          if (target) {
            target.lastTestedAt = new Date().toISOString();
            target.lastTestOk = true;
          }
        });
        return NextResponse.json({ ok: true, ...info });
      } catch (err) {
        await transact((s) => {
          const target = (s.wpSites || []).find((x) => x.id === site.id);
          if (target) {
            target.lastTestedAt = new Date().toISOString();
            target.lastTestOk = false;
          }
        });
        throw err;
      }
    }

    throw new AppError("Hành động WordPress không hợp lệ.", 400);
  } catch (e) {
    return handleError(e);
  }
}
