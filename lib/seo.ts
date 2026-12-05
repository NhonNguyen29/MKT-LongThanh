import type { SeoPost } from "./types";

export function slugifyVi(input: string): string {
  return String(input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 110);
}

/**
 * Strips dangerous tags/attributes from HTML while keeping SEO semantic formatting
 * (headings, paragraphs, lists, tables, figures, images, links, bold/italic).
 */
export function sanitizeSeoHtml(rawHtml: string): string {
  let html = String(rawHtml || "");
  // Remove scripts, styles, iframes, objects, embeds, forms
  html = html.replace(
    /<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    "",
  );
  html = html.replace(
    /<\s*(script|style|iframe|object|embed|form|input|button|meta|link|base)[^>]*\/?\s*>/gi,
    "",
  );
  // Remove inline event handlers (onclick=, onload=, onerror=, etc.)
  html = html.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Block javascript:, vbscript:, data:text/html in href/src
  html = html.replace(
    /(href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
    '$1="#"',
  );
  return html.trim();
}

export function stripHtmlToText(html: string): string {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export type ParsedHtmlDoc = {
  title: string;
  metaDescription: string;
  contentHtml: string;
  imageRefs: string[];
};

/**
 * Extracts title, meta description, body HTML, and local image src references
 * from a standalone HTML file (e.g. uploaded from Admin's local folder).
 */
export function parseHtmlDocument(rawHtml: string): ParsedHtmlDoc {
  const raw = String(rawHtml || "");
  const titleTag = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  const h1Tag = raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "";
  const metaDesc =
    raw.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["'][^>]*>/i,
    )?.[1] ||
    raw.match(
      /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["'][^>]*>/i,
    )?.[1] ||
    "";

  const bodyMatch = raw.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let body = bodyMatch ? bodyMatch[1] : raw;

  // Strip the leading H1 from body if we already promoted it to Post Title (avoid duplicate H1 in WP)
  const title = stripHtmlToText(h1Tag || titleTag).slice(0, 180);
  if (h1Tag) {
    body = body.replace(/<h1[^>]*>[\s\S]*?<\/h1>/i, "").trim();
  }

  const sanitized = sanitizeSeoHtml(body);
  const refs: string[] = [];
  const imgRegex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = imgRegex.exec(sanitized)) !== null) {
    const src = m[1].trim();
    if (src && !/^https?:\/\//i.test(src) && !/^data:/i.test(src)) {
      refs.push(src);
    }
  }

  return {
    title,
    metaDescription: stripHtmlToText(metaDesc).slice(0, 260),
    contentHtml: sanitized,
    imageRefs: Array.from(new Set(refs)),
  };
}

export type SeoCheckItem = {
  id: string;
  level: "pass" | "warn" | "error";
  label: string;
  detail: string;
};

export function evaluateSeoPreflight(
  post: Pick<
    SeoPost,
    | "title"
    | "slug"
    | "seoTitle"
    | "metaDescription"
    | "focusKeyphrase"
    | "contentHtml"
    | "featuredImageId"
    | "images"
  >,
): { score: number; items: SeoCheckItem[]; hasBlockingBrandError: boolean } {
  const items: SeoCheckItem[] = [];
  const plainText = stripHtmlToText(post.contentHtml);
  const wordCount = plainText ? plainText.split(/\s+/).length : 0;
  const kw = post.focusKeyphrase.trim().toLowerCase();
  const seoTitle = (post.seoTitle || post.title).trim();
  const metaDesc = post.metaDescription.trim();

  // 1. Brand & Contact Safety Check (Sao Viet Long Thanh)
  const combined = `${post.title} ${seoTitle} ${metaDesc} ${plainText}`;
  const hasOldPhone = /039\s*593\s*2901|593\s*2901/i.test(combined);
  const hasOldBranch = /bình thạnh|binh thanh/i.test(combined);
  const hasBlockingBrandError = hasOldPhone || hasOldBranch;
  if (hasBlockingBrandError) {
    items.push({
      id: "brand-contact",
      level: "error",
      label: "Phát hiện thông tin liên hệ cũ!",
      detail: hasOldPhone
        ? "Bài viết còn chứa số hotline cũ (039 593 2901). Hãy đổi sang 0812 114 345 · 0898 998 390."
        : "Bài viết còn nhắc cơ sở Bình Thạnh cũ. Hãy cập nhật sang Cơ sở Long Thành (72 Đinh Bộ Lĩnh).",
    });
  } else {
    items.push({
      id: "brand-contact",
      level: "pass",
      label: "Thông tin Sao Việt Long Thành sạch",
      detail: "Không phát hiện số điện thoại cũ hoặc địa chỉ chi nhánh cũ.",
    });
  }

  // 2. Focus Keyphrase
  if (!kw) {
    items.push({
      id: "focus-kw",
      level: "warn",
      label: "Chưa nhập Từ khóa chính (Yoast Focus Keyphrase)",
      detail: "Nhập từ khóa chính để đẩy sang Yoast SEO.",
    });
  } else {
    const inTitle = seoTitle.toLowerCase().includes(kw);
    const inIntro = plainText.slice(0, 350).toLowerCase().includes(kw);
    items.push({
      id: "focus-kw",
      level: inTitle && inIntro ? "pass" : "warn",
      label: inTitle && inIntro ? "Từ khóa chính đặt chuẩn" : "Tối ưu vị trí từ khóa chính",
      detail:
        inTitle && inIntro
          ? `Từ khóa "${post.focusKeyphrase}" có mặt ở Tiêu đề SEO & mở bài.`
          : `Nên đưa "${post.focusKeyphrase}" vào cả Tiêu đề SEO và đoạn mở bài đầu tiên.`,
    });
  }

  // 3. SEO Title length
  if (seoTitle.length >= 40 && seoTitle.length <= 65) {
    items.push({
      id: "seo-title",
      level: "pass",
      label: `Tiêu đề SEO chuẩn (${seoTitle.length} ký tự)`,
      detail: "Nằm trong khoảng hiển thị đẹp trên Google (40–65 ký tự).",
    });
  } else {
    items.push({
      id: "seo-title",
      level: "warn",
      label: `Tiêu đề SEO ${seoTitle.length} ký tự`,
      detail: "Khuyến nghị 40–65 ký tự để không bị cắt trên kết quả tìm kiếm.",
    });
  }

  // 4. Meta Description
  if (metaDesc.length >= 120 && metaDesc.length <= 165) {
    items.push({
      id: "meta-desc",
      level: "pass",
      label: `Mô tả Meta chuẩn (${metaDesc.length} ký tự)`,
      detail: "Hiển thị đầy đủ và thu hút nhấp chuột trên Google.",
    });
  } else {
    items.push({
      id: "meta-desc",
      level: "warn",
      label: `Mô tả Meta ${metaDesc.length} ký tự`,
      detail: "Khuyến nghị 120–165 ký tự, chứa từ khóa chính và lời kêu gọi.",
    });
  }

  // 5. Headings & Word Count
  const hasH2 = /<h2\b/i.test(post.contentHtml);
  const hasH1InBody = /<h1\b/i.test(post.contentHtml);
  if (hasH1InBody) {
    items.push({
      id: "headings",
      level: "warn",
      label: "Thân bài có thẻ H1 trùng lặp",
      detail: "WordPress đã dùng Tiêu đề làm H1; trong bài chỉ nên dùng H2, H3.",
    });
  } else if (hasH2 && wordCount >= 300) {
    items.push({
      id: "headings",
      level: "pass",
      label: `Bố cục H2 rõ ràng · ${wordCount} từ`,
      detail: "Có tiêu đề phụ H2 và độ dài đủ cho bài SEO.",
    });
  } else {
    items.push({
      id: "headings",
      level: "warn",
      label: `Độ dài ${wordCount} từ · ${hasH2 ? "Đã có H2" : "Chưa có H2"}`,
      detail: "Bài SEO nên từ 300 từ trở lên và chia mục bằng thẻ H2/H3.",
    });
  }

  // 6. Featured Image & Alt Text
  const missingAlt = post.images.filter((i) => !i.alt.trim()).length;
  if (post.featuredImageId && missingAlt === 0) {
    items.push({
      id: "images",
      level: "pass",
      label: `Đã chọn Ảnh đại diện · ${post.images.length} ảnh đủ Alt`,
      detail: "Ảnh sẽ được tự động đẩy lên WordPress Media khi xuất bản.",
    });
  } else {
    items.push({
      id: "images",
      level: "warn",
      label: !post.featuredImageId
        ? "Chưa chọn Ảnh đại diện (Featured Image)"
        : `Có ${missingAlt} ảnh thiếu mô tả Alt SEO`,
      detail: "Chọn 1 ảnh đại diện và điền Alt Text mô tả cho từng ảnh.",
    });
  }

  const passed = items.filter((i) => i.level === "pass").length;
  const score = Math.round((passed / items.length) * 100);
  return { score, items, hasBlockingBrandError };
}
