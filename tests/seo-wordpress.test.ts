import test from "node:test";
import assert from "node:assert/strict";
import { encryptSecret, decryptSecret } from "../lib/security";
import {
  slugifyVi,
  sanitizeSeoHtml,
  parseHtmlDocument,
  evaluateSeoPreflight,
} from "../lib/seo";
import { normalizeWpSiteUrl } from "../lib/wordpress";
import { snapshot } from "../lib/service";
import { initialState } from "../lib/seed";

test("AES-256-GCM encryptSecret / decryptSecret roundtrip and tamper detection", () => {
  const plain = "abcd efgh ijkl mnop qrst uvwx";
  const enc = encryptSecret(plain);
  assert.ok(enc.startsWith("v1:"));
  assert.notEqual(enc, plain);
  assert.equal(decryptSecret(enc), plain);

  const tampered = enc.slice(0, -3) + "AAA";
  assert.throws(() => decryptSecret(tampered));
});

test("slugifyVi converts Vietnamese diacritics cleanly", () => {
  assert.equal(
    slugifyVi("Khóa học Tin Học Văn Phòng & Đồ Họa tại Long Thành!"),
    "khoa-hoc-tin-hoc-van-phong-do-hoa-tai-long-thanh",
  );
  assert.equal(slugifyVi("Định dạng chuẩn Nghị định 30"), "dinh-dang-chuan-nghi-dinh-30");
});

test("sanitizeSeoHtml strips XSS scripts and inline handlers while preserving SEO HTML", () => {
  const dirty =
    '<h2>Mục 1</h2><script>alert(1)</script><p onclick="evil()">Nội dung <a href="javascript:alert(2)">xấu</a> & <a href="https://www.tinhocsaoviet.com">tốt</a></p><img src="/api/seo/image?id=seo_12345678" onerror="steal()" alt="Ảnh lớp học" />';
  const clean = sanitizeSeoHtml(dirty);
  assert.ok(!clean.includes("<script"));
  assert.ok(!clean.includes("onclick"));
  assert.ok(!clean.includes("onerror"));
  assert.ok(!clean.includes("javascript:"));
  assert.ok(clean.includes("<h2>Mục 1</h2>"));
  assert.ok(clean.includes("https://www.tinhocsaoviet.com"));
  assert.ok(clean.includes('/api/seo/image?id=seo_12345678'));
});

test("parseHtmlDocument extracts title, meta description, body without duplicate H1, and local images", () => {
  const html = `<!doctype html>
  <html><head>
    <title>Tiêu đề HTML</title>
    <meta name="description" content="Mô tả chuẩn SEO cho lớp học Sao Việt Long Thành" />
  </head><body>
    <h1>Khóa Học AutoCAD Long Thành</h1>
    <h2>Nội dung học</h2>
    <p>Thực hành 100% trên máy.</p>
    <img src="./images/lop-cad.jpg" alt="Lớp AutoCAD" />
    <img src="https://example.com/remote.png" alt="Remote" />
  </body></html>`;
  const parsed = parseHtmlDocument(html);
  assert.equal(parsed.title, "Khóa Học AutoCAD Long Thành");
  assert.equal(
    parsed.metaDescription,
    "Mô tả chuẩn SEO cho lớp học Sao Việt Long Thành",
  );
  assert.ok(!parsed.contentHtml.includes("<h1>"));
  assert.ok(parsed.contentHtml.includes("<h2>Nội dung học</h2>"));
  assert.deepEqual(parsed.imageRefs, ["./images/lop-cad.jpg"]);
});

test("evaluateSeoPreflight blocks old phone 039 593 2901 and Bình Thạnh", () => {
  const bad = evaluateSeoPreflight({
    title: "Khóa học Excel Long Thành",
    slug: "khoa-hoc-excel-long-thanh",
    seoTitle: "Khóa học Excel Long Thành thực hành 100% tại Sao Việt",
    metaDescription:
      "Đăng ký khóa học Excel thực hành tại Trung Tâm Tin Học Sao Việt Long Thành, cầm tay chỉ việc cho người mới bắt đầu.",
    focusKeyphrase: "khóa học excel",
    contentHtml: "<h2>Liên hệ</h2><p>Gọi ngay 039 593 2901 để đăng ký.</p>",
    featuredImageId: "seo_1234567890ab",
    images: [],
  });
  assert.equal(bad.hasBlockingBrandError, true);

  const good = evaluateSeoPreflight({
    title: "Khóa học Excel Long Thành",
    slug: "khoa-hoc-excel-long-thanh",
    seoTitle: "Khóa học Excel Long Thành thực hành 100% tại Sao Việt",
    metaDescription:
      "Đăng ký khóa học Excel Long Thành tại Trung Tâm Tin Học Sao Việt (72 Đinh Bộ Lĩnh), thực hành 100% trên máy, hotline 0812 114 345.",
    focusKeyphrase: "khóa học excel",
    contentHtml:
      "<h2>Giới thiệu khóa học Excel</h2><p>" +
      "Khóa học Excel thực hành tại Long Thành giúp học viên làm chủ công thức sống, báo cáo chuẩn xác. ".repeat(
        25,
      ) +
      "</p>",
    featuredImageId: "seo_1234567890ab",
    images: [
      {
        id: "seo_1234567890ab",
        name: "cover.jpg",
        contentType: "image/jpeg",
        sizeBytes: 120000,
        alt: "Lớp học Excel Long Thành",
        uploadedById: "owner",
        uploadedAt: new Date().toISOString(),
      },
    ],
  });
  assert.equal(good.hasBlockingBrandError, false);
  assert.equal(good.score, 100);
});

test("normalizeWpSiteUrl enforces HTTPS and blocks private SSRF hosts", () => {
  assert.equal(
    normalizeWpSiteUrl("https://www.tinhocsaoviet.com/"),
    "https://www.tinhocsaoviet.com",
  );
  assert.throws(() => normalizeWpSiteUrl("http://www.tinhocsaoviet.com"));
  assert.throws(() => normalizeWpSiteUrl("https://localhost/wp"));
  assert.throws(() => normalizeWpSiteUrl("https://127.0.0.1"));
  assert.throws(() => normalizeWpSiteUrl("https://192.168.1.10"));
  assert.throws(() => normalizeWpSiteUrl("https://169.254.169.254"));
});

test("snapshot hides wpSites from employees and never leaks encryptedAppPassword to anyone", () => {
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "TestPassword123456!";
  const state = initialState();
  const owner = state.users[0];
  const emp = {
    id: "emp-1",
    name: "Quang Huy",
    email: "huy@test.local",
    role: "employee" as const,
    active: true,
    passwordHash: "hash",
  };
  state.users.push(emp);
  state.wpSites = [
    {
      id: "WP-1",
      name: "Sao Việt Web",
      url: "https://www.tinhocsaoviet.com",
      username: "admin",
      encryptedAppPassword: encryptSecret("super-secret-app-pass"),
      isDefault: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];
  state.seoPosts = [
    {
      id: "SEO-1",
      title: "Bài của Huy",
      slug: "bai-cua-huy",
      excerpt: "",
      contentHtml: "<p>Test</p>",
      seoTitle: "",
      metaDescription: "",
      focusKeyphrase: "",
      featuredImageId: null,
      images: [],
      categoryIds: [],
      tagNames: [],
      taskId: null,
      status: "draft",
      authorId: emp.id,
      authorName: emp.name,
      source: "editor",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    },
    {
      id: "SEO-2",
      title: "Bài riêng của Admin",
      slug: "bai-admin",
      excerpt: "",
      contentHtml: "<p>Admin</p>",
      seoTitle: "",
      metaDescription: "",
      focusKeyphrase: "",
      featuredImageId: null,
      images: [],
      categoryIds: [],
      tagNames: [],
      taskId: null,
      status: "draft",
      authorId: owner.id,
      authorName: owner.name,
      source: "folder_html",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    },
  ];

  const empSnap = snapshot(state, emp, "local", false);
  assert.equal(empSnap.wpSites.length, 0);
  assert.equal(empSnap.seoPosts.length, 1);
  assert.equal(empSnap.seoPosts[0].id, "SEO-1");

  const ownerSnap = snapshot(state, owner, "local", false);
  assert.equal(ownerSnap.wpSites.length, 1);
  assert.equal(ownerSnap.wpSites[0].hasPassword, true);
  assert.equal(
    "encryptedAppPassword" in (ownerSnap.wpSites[0] as Record<string, unknown>),
    false,
  );
  assert.equal(ownerSnap.seoPosts.length, 2);
});
