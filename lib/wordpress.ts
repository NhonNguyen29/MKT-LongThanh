import { AppError } from "./permissions";
import { decryptSecret } from "./security";
import { slugifyVi } from "./seo";
import type { SeoImage, SeoPost, WpSite } from "./types";

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\./,
  /^::1$/,
  /^\[::1\]$/,
  /\.local$/i,
  /\.internal$/i,
];

export function normalizeWpSiteUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new AppError("URL website WordPress không hợp lệ.");
  }
  if (u.protocol !== "https:") {
    throw new AppError(
      "URL WordPress bắt buộc dùng https:// để bảo mật Application Password.",
    );
  }
  if (PRIVATE_HOST_PATTERNS.some((rx) => rx.test(u.hostname))) {
    throw new AppError("Không cho phép kết nối tới địa chỉ mạng nội bộ.");
  }
  return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, ""));
}

function wpAuthHeaders(username: string, appPassword: string) {
  const cleanPass = String(appPassword || "").replace(/\s+/g, "");
  const token = Buffer.from(`${username.trim()}:${cleanPass}`, "utf8").toString(
    "base64",
  );
  const value = `Basic ${token}`;
  return {
    Authorization: value,
    "X-WP-Authorization": value,
  };
}

export type WpCategory = {
  id: number;
  name: string;
  slug: string;
  count: number;
};

async function wpFetchJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs = 25000,
): Promise<{ status: number; data: T }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res = await fetch(url, { ...init, redirect: "manual", signal: ctrl.signal });
    // Preserve Authorization header if site redirects www <-> apex on same registrable domain
    if ([301, 302, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (loc && loc.startsWith("https://")) {
        const fromHost = new URL(url).hostname.replace(/^www\./, "");
        const toHost = new URL(loc).hostname.replace(/^www\./, "");
        if (fromHost === toHost) {
          res = await fetch(loc, { ...init, redirect: "manual", signal: ctrl.signal });
        }
      }
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text.slice(0, 300) };
    }
    if (!res.ok) {
      const errObj = parsed as { message?: string; code?: string };
      const msg = errObj?.message || `HTTP ${res.status}`;
      if (res.status === 401 && errObj?.code === "rest_not_logged_in") {
        throw new AppError(
          "WordPress báo chưa đăng nhập (401). Kiểm tra 2 điểm: (1) Ô Tài khoản phải là Username/Email đăng nhập wp-admin (không phải tên nhãn App Password); (2) Hosting LiteSpeed/Apache cần bật chuyển tiếp header Authorization trong .htaccess.",
          502,
        );
      }
      throw new AppError(`WordPress trả lỗi (${res.status}): ${msg}`, 502);
    }
    return { status: res.status, data: parsed as T };
  } catch (e) {
    if (e instanceof AppError) throw e;
    if ((e as Error)?.name === "AbortError") {
      throw new AppError("Kết nối WordPress quá thời gian chờ (25 giây).", 504);
    }
    throw new AppError(
      "Không thể kết nối tới WordPress. Kiểm tra lại URL, SSL và tường lửa REST API.",
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function testWpConnection(site: WpSite): Promise<{
  userDisplayName: string;
  userId: number;
  categories: WpCategory[];
}> {
  const baseUrl = normalizeWpSiteUrl(site.url);
  const appPassword = decryptSecret(site.encryptedAppPassword);
  const headers = {
    ...wpAuthHeaders(site.username, appPassword),
    Accept: "application/json",
  };

  const me = await wpFetchJson<{ id: number; name: string }>(
    `${baseUrl}/wp-json/wp/v2/users/me?context=edit`,
    { method: "GET", headers },
  );

  let categories: WpCategory[] = [];
  try {
    const cats = await wpFetchJson<WpCategory[]>(
      `${baseUrl}/wp-json/wp/v2/categories?per_page=100&orderby=name&order=asc`,
      { method: "GET", headers },
    );
    categories = (cats.data || []).map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      count: c.count || 0,
    }));
  } catch {
    categories = [];
  }

  return {
    userDisplayName: me.data.name || site.username,
    userId: me.data.id,
    categories,
  };
}

function safeWpFilename(name: string, slugPrefix: string, contentType: string) {
  const extFromType: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
  };
  const base = name.replace(/\.[^.]+$/, "");
  const cleanBase = slugifyVi(base) || slugifyVi(slugPrefix) || "saoviet-img";
  const ext = extFromType[contentType] || ".jpg";
  return `${cleanBase.slice(0, 64)}${ext}`;
}

export async function uploadImageToWordPress(
  site: WpSite,
  img: SeoImage,
  bytes: Buffer,
  slugPrefix: string,
): Promise<{ wpMediaId: number; wpSourceUrl: string }> {
  const baseUrl = normalizeWpSiteUrl(site.url);
  const appPassword = decryptSecret(site.encryptedAppPassword);
  const authHeaders = wpAuthHeaders(site.username, appPassword);
  const fileName = safeWpFilename(img.name, slugPrefix, img.contentType);

  const uploaded = await wpFetchJson<{ id: number; source_url: string }>(
    `${baseUrl}/wp-json/wp/v2/media`,
    {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": img.contentType,
        "Content-Disposition": `attachment; filename="${fileName}"`,
        Accept: "application/json",
      },
      body: new Uint8Array(bytes),
    },
    45000,
  );

  // Set SEO Alt Text & Title on the uploaded media item
  if (img.alt.trim()) {
    try {
      await wpFetchJson(
        `${baseUrl}/wp-json/wp/v2/media/${uploaded.data.id}`,
        {
          method: "POST",
          headers: {
            ...authHeaders,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            alt_text: img.alt.trim(),
            title: img.alt.trim(),
          }),
        },
        15000,
      );
    } catch {
      // Non-fatal: image is already uploaded
    }
  }

  return {
    wpMediaId: uploaded.data.id,
    wpSourceUrl: uploaded.data.source_url,
  };
}

async function resolveWpTagIds(
  baseUrl: string,
  authHeaders: Record<string, string>,
  tagNames: string[],
): Promise<number[]> {
  const ids: number[] = [];
  for (const raw of tagNames.slice(0, 15)) {
    const name = raw.trim();
    if (!name) continue;
    try {
      const search = await wpFetchJson<Array<{ id: number; name: string }>>(
        `${baseUrl}/wp-json/wp/v2/tags?search=${encodeURIComponent(name)}&per_page=10`,
        { method: "GET", headers: { ...authHeaders, Accept: "application/json" } },
        10000,
      );
      const exact = (search.data || []).find(
        (t) => t.name.toLowerCase() === name.toLowerCase(),
      );
      if (exact) {
        ids.push(exact.id);
        continue;
      }
      const created = await wpFetchJson<{ id: number }>(
        `${baseUrl}/wp-json/wp/v2/tags`,
        {
          method: "POST",
          headers: {
            ...authHeaders,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ name }),
        },
        10000,
      );
      if (created.data?.id) ids.push(created.data.id);
    } catch {
      // Skip tag error so post publishing still succeeds
    }
  }
  return Array.from(new Set(ids));
}

export async function publishSeoPostToWordPress(params: {
  site: WpSite;
  post: SeoPost;
  targetStatus: "draft" | "publish";
  categoryIds: number[];
  tagNames: string[];
  loadImageBytes: (imageId: string) => Promise<Buffer>;
}): Promise<{
  wpPostId: number;
  wpPostUrl: string;
  wpStatus: "draft" | "publish";
  updatedImages: SeoImage[];
  yoastMetaConfirmed: boolean;
}> {
  const { site, post, targetStatus, categoryIds, tagNames, loadImageBytes } =
    params;
  const baseUrl = normalizeWpSiteUrl(site.url);
  const appPassword = decryptSecret(site.encryptedAppPassword);
  const authHeaders = wpAuthHeaders(site.username, appPassword);

  // 1. Collect image IDs referenced in featuredImageId or contentHtml
  const usedIds = new Set<string>();
  if (post.featuredImageId) usedIds.add(post.featuredImageId);
  const refRegex = /\/api\/seo\/image\?id=([a-zA-Z0-9_-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(post.contentHtml)) !== null) {
    usedIds.add(m[1]);
  }

  // 2. Upload any un-uploaded images for this WP site
  const urlMap = new Map<string, { wpMediaId: number; wpSourceUrl: string }>();
  const updatedImages: SeoImage[] = [];
  for (const img of post.images) {
    if (!usedIds.has(img.id)) {
      updatedImages.push(img);
      continue;
    }
    if (img.wpSiteId === site.id && img.wpMediaId && img.wpSourceUrl) {
      urlMap.set(img.id, {
        wpMediaId: img.wpMediaId,
        wpSourceUrl: img.wpSourceUrl,
      });
      updatedImages.push(img);
      continue;
    }
    const bytes = await loadImageBytes(img.id);
    const up = await uploadImageToWordPress(site, img, bytes, post.slug || post.title);
    urlMap.set(img.id, up);
    updatedImages.push({
      ...img,
      wpSiteId: site.id,
      wpMediaId: up.wpMediaId,
      wpSourceUrl: up.wpSourceUrl,
    });
  }

  // 3. Rewrite internal /api/seo/image?id=... URLs to real WordPress media URLs
  const finalHtml = post.contentHtml.replace(
    /(?:https?:\/\/[^"' \s]+)?\/api\/seo\/image\?id=([a-zA-Z0-9_-]+)/g,
    (full, id) => urlMap.get(id)?.wpSourceUrl || full,
  );

  // 4. Resolve tags
  const tagIds = await resolveWpTagIds(baseUrl, authHeaders, tagNames);

  // 5. Build WordPress + Yoast SEO payload
  const featuredWpId = post.featuredImageId
    ? urlMap.get(post.featuredImageId)?.wpMediaId
    : undefined;

  const wpBody: Record<string, unknown> = {
    title: post.title.trim(),
    slug: post.slug.trim() || slugifyVi(post.title),
    content: finalHtml,
    excerpt: post.excerpt.trim() || post.metaDescription.trim(),
    status: targetStatus,
    ...(featuredWpId ? { featured_media: featuredWpId } : {}),
    ...(categoryIds.length ? { categories: categoryIds } : {}),
    ...(tagIds.length ? { tags: tagIds } : {}),
    meta: {
      _yoast_wpseo_title: (post.seoTitle || post.title).trim(),
      _yoast_wpseo_metadesc: post.metaDescription.trim(),
      _yoast_wpseo_focuskw: post.focusKeyphrase.trim(),
    },
  };

  // Update existing post if republishing to the same site
  const isUpdate = Boolean(post.wpPostId && post.wpSiteId === site.id);
  const endpoint = isUpdate
    ? `${baseUrl}/wp-json/wp/v2/posts/${post.wpPostId}`
    : `${baseUrl}/wp-json/wp/v2/posts`;

  const saved = await wpFetchJson<{
    id: number;
    link: string;
    status: string;
    meta?: Record<string, unknown>;
  }>(
    endpoint,
    {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(wpBody),
    },
    35000,
  );

  const meta = saved.data.meta || {};
  const yoastMetaConfirmed = Boolean(
    meta._yoast_wpseo_title ||
      meta._yoast_wpseo_metadesc ||
      meta._yoast_wpseo_focuskw,
  );

  return {
    wpPostId: saved.data.id,
    wpPostUrl: saved.data.link,
    wpStatus: saved.data.status === "publish" ? "publish" : "draft",
    updatedImages,
    yoastMetaConfirmed,
  };
}
