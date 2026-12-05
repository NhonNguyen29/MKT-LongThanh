"use client";
import { useMemo, useRef, useState } from "react";
import {
  FileText,
  Plus,
  Upload,
  FolderUp,
  Image as ImageIcon,
  Eye,
  Code2,
  Send,
  Save,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
  Trash2,
  Star,
  Globe,
  RefreshCw,
  Check,
  MessageSquareWarning,
} from "lucide-react";
import {
  evaluateSeoPreflight,
  parseHtmlDocument,
  sanitizeSeoHtml,
  slugifyVi,
} from "@/lib/seo";
import type {
  SafeWpSite,
  SeoImage,
  SeoPost,
  SeoPostStatus,
  Task,
} from "@/lib/types";

const STATUS_META: Record<SeoPostStatus, { label: string; cls: string }> = {
  draft: { label: "Bản nháp", cls: "todo" },
  review: { label: "Chờ duyệt", cls: "review" },
  changes: { label: "Cần chỉnh sửa", cls: "changes" },
  approved: { label: "Đã duyệt", cls: "approved" },
  published: { label: "Đã xuất bản WP", cls: "done" },
};

type WpCat = { id: number; name: string; slug: string; count: number };

async function compressImageIfNeeded(file: File): Promise<File> {
  if (file.size <= 1_800_000 || file.type === "image/gif") return file;
  try {
    const bmp = await createImageBitmap(file);
    const maxW = 1600;
    const scale = bmp.width > maxW ? maxW / bmp.width : 1;
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, w, h);
    const outType = file.type === "image/png" ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outType, 0.85),
    );
    if (!blob || blob.size >= file.size) return file;
    const ext = outType === "image/webp" ? ".webp" : ".jpg";
    const newName = file.name.replace(/\.[^.]+$/, "") + ext;
    return new File([blob], newName, { type: outType });
  } catch {
    return file;
  }
}

async function uploadSingleSeoImage(file: File, alt?: string): Promise<SeoImage> {
  const ready = await compressImageIfNeeded(file);
  const fd = new FormData();
  fd.append("file", ready);
  fd.append("fileName", ready.name);
  if (alt) fd.append("alt", alt);
  const r = await fetch("/api/seo/image", { method: "POST", body: fd });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || `Không thể tải ảnh ${file.name}`);
  return d.image as SeoImage;
}

function makeBlankDraft(defaultTaskId: string | null) {
  return {
    id: undefined as string | undefined,
    version: undefined as number | undefined,
    title: "",
    slug: "",
    excerpt: "",
    contentHtml: "<h2>Giới thiệu</h2>\n<p>Nhập nội dung bài viết SEO tại đây...</p>",
    seoTitle: "",
    metaDescription: "",
    focusKeyphrase: "",
    featuredImageId: null as string | null,
    images: [] as SeoImage[],
    categoryIds: [] as number[],
    tagNamesText: "",
    taskId: defaultTaskId,
    source: "editor" as "editor" | "folder_html",
  };
}

export function SeoStudio({
  posts,
  tasks,
  wpSites,
  currentUserId,
  manage,
  onReload,
  onToast,
  onGoSettings,
}: {
  posts: SeoPost[];
  tasks: Task[];
  wpSites: SafeWpSite[];
  currentUserId: string;
  manage: boolean;
  onReload: () => Promise<void>;
  onToast: (msg: string) => void;
  onGoSettings: () => void;
}) {
  const [filterStatus, setFilterStatus] = useState<"all" | SeoPostStatus>("all");
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | "new" | null>(
    posts[0]?.id ?? "new",
  );
  const [editorMode, setEditorMode] = useState<"code" | "preview">("code");
  const [draft, setDraft] = useState(() => {
    const first = posts[0];
    if (first) {
      return {
        id: first.id,
        version: first.version,
        title: first.title,
        slug: first.slug,
        excerpt: first.excerpt,
        contentHtml: first.contentHtml,
        seoTitle: first.seoTitle,
        metaDescription: first.metaDescription,
        focusKeyphrase: first.focusKeyphrase,
        featuredImageId: first.featuredImageId,
        images: first.images,
        categoryIds: first.categoryIds,
        tagNamesText: first.tagNames.join(", "),
        taskId: first.taskId,
        source: first.source,
      };
    }
    return makeBlankDraft(null);
  });

  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadNote, setUploadNote] = useState("");
  const [error, setError] = useState("");
  const [reviewNoteInput, setReviewNoteInput] = useState("");
  const [selectedWpSiteId, setSelectedWpSiteId] = useState<string>(
    () => wpSites.find((s) => s.isDefault)?.id || wpSites[0]?.id || "",
  );
  const [wpCats, setWpCats] = useState<WpCat[]>([]);
  const [loadingCats, setLoadingCats] = useState(false);
  const [publishFeedback, setPublishFeedback] = useState("");

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);

  const activePost = useMemo(
    () => (activeId && activeId !== "new" ? posts.find((p) => p.id === activeId) || null : null),
    [posts, activeId],
  );

  const canEditCurrent = useMemo(() => {
    if (manage) return true;
    if (!activePost) return true;
    return (
      activePost.authorId === currentUserId &&
      ["draft", "changes"].includes(activePost.status)
    );
  }, [manage, activePost, currentUserId]);

  const selectableTasks = useMemo(
    () =>
      tasks.filter(
        (t) =>
          !t.archived &&
          !t.deletedAt &&
          (manage || t.assignee === currentUserId),
      ),
    [tasks, manage, currentUserId],
  );

  const filteredPosts = useMemo(() => {
    return posts.filter((p) => {
      if (filterStatus !== "all" && p.status !== filterStatus) return false;
      if (
        query.trim() &&
        !`${p.title} ${p.focusKeyphrase} ${p.authorName}`
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [posts, filterStatus, query]);

  const preflight = useMemo(
    () =>
      evaluateSeoPreflight({
        title: draft.title,
        slug: draft.slug || slugifyVi(draft.title),
        seoTitle: draft.seoTitle,
        metaDescription: draft.metaDescription,
        focusKeyphrase: draft.focusKeyphrase,
        contentHtml: draft.contentHtml,
        featuredImageId: draft.featuredImageId,
        images: draft.images,
      }),
    [draft],
  );

  function selectPost(post: SeoPost) {
    setActiveId(post.id);
    setError("");
    setPublishFeedback("");
    setReviewNoteInput(post.reviewNote || "");
    if (post.wpSiteId) setSelectedWpSiteId(post.wpSiteId);
    setDraft({
      id: post.id,
      version: post.version,
      title: post.title,
      slug: post.slug,
      excerpt: post.excerpt,
      contentHtml: post.contentHtml,
      seoTitle: post.seoTitle,
      metaDescription: post.metaDescription,
      focusKeyphrase: post.focusKeyphrase,
      featuredImageId: post.featuredImageId,
      images: post.images,
      categoryIds: post.categoryIds,
      tagNamesText: post.tagNames.join(", "),
      taskId: post.taskId,
      source: post.source,
    });
  }

  function startNewPost() {
    setActiveId("new");
    setError("");
    setPublishFeedback("");
    setReviewNoteInput("");
    const defaultSeoTask =
      selectableTasks.find((t) => t.channel === "SEO Website")?.id || null;
    setDraft(makeBlankDraft(defaultSeoTask));
  }

  function insertSnippet(before: string, after = "", placeholder = "") {
    const el = textareaRef.current;
    if (!el) {
      setDraft((d) => ({
        ...d,
        contentHtml: d.contentHtml + "\n" + before + placeholder + after,
      }));
      return;
    }
    const start = el.selectionStart ?? draft.contentHtml.length;
    const end = el.selectionEnd ?? draft.contentHtml.length;
    const selected = draft.contentHtml.slice(start, end) || placeholder;
    const next =
      draft.contentHtml.slice(0, start) +
      before +
      selected +
      after +
      draft.contentHtml.slice(end);
    setDraft((d) => ({ ...d, contentHtml: next }));
    setTimeout(() => {
      el.focus();
      const pos = start + before.length + selected.length;
      el.setSelectionRange(pos, pos);
    }, 0);
  }

  async function handleUploadImages(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    setUploading(true);
    setError("");
    const files = Array.from(fileList);
    try {
      const uploaded: SeoImage[] = [];
      for (let i = 0; i < files.length; i++) {
        setUploadNote(`Đang tải ảnh ${i + 1}/${files.length}: ${files[i].name}`);
        const img = await uploadSingleSeoImage(files[i]);
        uploaded.push(img);
      }
      setDraft((d) => ({
        ...d,
        images: [...d.images, ...uploaded],
        featuredImageId: d.featuredImageId || uploaded[0]?.id || null,
      }));
      onToast(`Đã tải lên ${uploaded.length} ảnh SEO`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      setUploadNote("");
      if (imgInputRef.current) imgInputRef.current.value = "";
    }
  }

  async function handleImportHtmlFolder(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    setUploading(true);
    setError("");
    setPublishFeedback("");
    try {
      const files = Array.from(fileList);
      const htmlFile = files.find((f) => /\.html?$/i.test(f.name));
      if (!htmlFile) {
        throw new Error(
          "Không tìm thấy tệp .html nào trong thư mục đã chọn.",
        );
      }
      const imageFiles = files.filter((f) =>
        /^image\/(jpeg|png|webp|gif)$/i.test(f.type) ||
        /\.(jpe?g|png|webp|gif)$/i.test(f.name),
      );

      setUploadNote(`Đang đọc tệp HTML: ${htmlFile.name}...`);
      const rawHtml = await htmlFile.text();
      const parsed = parseHtmlDocument(rawHtml);

      // Upload all images found in the folder and map by filename & relative path
      const uploadedImages: SeoImage[] = [];
      const refUrlMap = new Map<string, string>();
      for (let i = 0; i < imageFiles.length; i++) {
        const f = imageFiles[i];
        setUploadNote(
          `Đang tải ảnh từ thư mục (${i + 1}/${imageFiles.length}): ${f.name}`,
        );
        const img = await uploadSingleSeoImage(f);
        uploadedImages.push(img);
        const url = `/api/seo/image?id=${img.id}`;
        refUrlMap.set(f.name.toLowerCase(), url);
        const rel = (
          (f as File & { webkitRelativePath?: string }).webkitRelativePath ||
          f.name
        ).replace(/\\/g, "/");
        const withoutTop = rel.split("/").slice(1).join("/");
        if (withoutTop) refUrlMap.set(withoutTop.toLowerCase(), url);
        refUrlMap.set(rel.toLowerCase(), url);
      }

      // Rewrite local <img src="..."> in parsed HTML to uploaded /api/seo/image?id=...
      const rewrittenHtml = parsed.contentHtml.replace(
        /(<img[^>]+src=["'])([^"']+)(["'][^>]*>)/gi,
        (full, pre, src, post) => {
          const clean = String(src)
            .replace(/^\.\//, "")
            .replace(/\\/g, "/")
            .trim();
          const base = clean.split("/").pop()?.toLowerCase() || "";
          const mapped =
            refUrlMap.get(clean.toLowerCase()) ||
            refUrlMap.get(decodeURIComponent(base)) ||
            refUrlMap.get(base);
          return mapped ? `${pre}${mapped}${post}` : full;
        },
      );

      // Pick cover/thumb/featured image or first image automatically
      const cover =
        uploadedImages.find((img) =>
          /cover|thumb|feature|banner|bia|daidien/i.test(img.name),
        ) || uploadedImages[0];

      const title =
        parsed.title || htmlFile.name.replace(/\.html?$/i, "").replace(/[-_]+/g, " ");

      setActiveId("new");
      setDraft({
        id: undefined,
        version: undefined,
        title,
        slug: slugifyVi(title),
        excerpt: parsed.metaDescription,
        contentHtml: rewrittenHtml,
        seoTitle: title.slice(0, 65),
        metaDescription: parsed.metaDescription.slice(0, 160),
        focusKeyphrase: "",
        featuredImageId: cover?.id || null,
        images: uploadedImages,
        categoryIds: [],
        tagNamesText: "",
        taskId: null,
        source: "folder_html",
      });
      setEditorMode("preview");
      onToast(
        `Đã nhập bài HTML "${title}" kèm ${uploadedImages.length} ảnh từ thư mục!`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      setUploadNote("");
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  }

  async function savePost(submitForReview: boolean): Promise<SeoPost | null> {
    setBusy(true);
    setError("");
    setPublishFeedback("");
    try {
      const tagNames = draft.tagNamesText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const r = await fetch("/api/seo/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "savePost",
          payload: {
            ...(draft.id ? { id: draft.id, version: draft.version } : {}),
            title: draft.title,
            slug: draft.slug || slugifyVi(draft.title),
            excerpt: draft.excerpt,
            contentHtml: draft.contentHtml,
            seoTitle: draft.seoTitle,
            metaDescription: draft.metaDescription,
            focusKeyphrase: draft.focusKeyphrase,
            featuredImageId: draft.featuredImageId,
            images: draft.images,
            categoryIds: draft.categoryIds,
            tagNames,
            taskId: draft.taskId,
            source: draft.source,
            submitForReview,
          },
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Chưa thể lưu bài viết SEO.");
      await onReload();
      if (d.post) selectPost(d.post as SeoPost);
      onToast(
        submitForReview
          ? "Đã gửi bài viết SEO chờ Admin duyệt!"
          : "Đã lưu bài viết SEO lên MKT-LongThanh",
      );
      return (d.post as SeoPost) || null;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleReview(decision: "approved" | "changes") {
    if (!activePost) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/seo/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reviewPost",
          payload: {
            id: activePost.id,
            decision,
            reviewNote: reviewNoteInput,
          },
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Chưa thể cập nhật duyệt bài.");
      await onReload();
      if (d.post) selectPost(d.post as SeoPost);
      onToast(
        decision === "approved"
          ? "Đã duyệt bài viết SEO — sẵn sàng đẩy lên WordPress!"
          : "Đã trả bài yêu cầu nhân viên chỉnh sửa",
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeletePost() {
    if (!activePost) return;
    if (!confirm(`Xóa bài viết SEO "${activePost.title}"?`)) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/seo/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "deletePost",
          payload: { id: activePost.id },
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Không thể xóa bài viết.");
      await onReload();
      startNewPost();
      onToast("Đã xóa bài viết SEO");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function loadCategoriesFromWp(siteId: string) {
    if (!siteId) return;
    setLoadingCats(true);
    setError("");
    try {
      const r = await fetch("/api/wordpress/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "testSite", payload: { id: siteId } }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Không thể tải chuyên mục WordPress.");
      setWpCats(d.categories || []);
      onToast(`Đã tải ${(d.categories || []).length} chuyên mục từ WordPress`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingCats(false);
    }
  }

  async function handlePublishWordPress(targetStatus: "draft" | "publish") {
    if (!draft.title.trim()) {
      setError("Vui lòng nhập tiêu đề bài viết trước khi đẩy lên WordPress.");
      return;
    }
    if (!selectedWpSiteId) {
      setError("Chưa chọn website WordPress đích. Hãy cấu hình trong mục Cài đặt.");
      return;
    }
    if (preflight.hasBlockingBrandError) {
      setError(
        "Bài viết còn số hotline cũ (039 593 2901) hoặc chi nhánh Bình Thạnh. Vui lòng sửa trước khi xuất bản!",
      );
      return;
    }
    setBusy(true);
    setError("");
    setPublishFeedback("");
    try {
      // Save latest unsaved edits (or newly imported article) first
      const saved = await savePost(false);
      const targetPostId = saved?.id || activePost?.id;
      if (!targetPostId) return;

      const tagNames = draft.tagNamesText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const r = await fetch("/api/wordpress/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postId: targetPostId,
          wpSiteId: selectedWpSiteId,
          targetStatus,
          categoryIds: draft.categoryIds,
          tagNames,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Xuất bản WordPress thất bại.");
      await onReload();
      if (d.post) selectPost(d.post as SeoPost);
      const yoastNote = d.yoastMetaConfirmed
        ? "Yoast SEO (Title, Meta, Keyphrase) đã đồng bộ!"
        : "Bài & ảnh đã lên WordPress! (Lưu ý: nếu Yoast chưa hiện Meta/Keyphrase, hãy dán đoạn PHP 10 dòng trong Cài đặt WordPress.)";
      setPublishFeedback(
        `${targetStatus === "publish" ? "Đã xuất bản công khai" : "Đã đẩy bản nháp"} (WP #${d.wpPostId}). ${yoastNote}`,
      );
      onToast(
        targetStatus === "publish"
          ? "Đã xuất bản bài SEO lên WordPress!"
          : "Đã đẩy bản nháp lên WordPress!",
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="seo-studio">
      {/* Top Toolbar */}
      <div className="panel seo-topbar">
        <div className="seo-topbar-left">
          <div className="seo-filter-pills">
            {(
              [
                ["all", `Tất cả (${posts.length})`],
                ["draft", "Nháp"],
                ["review", `Chờ duyệt (${posts.filter((p) => p.status === "review").length})`],
                ["changes", "Cần sửa"],
                ["approved", "Đã duyệt"],
                ["published", "Đã lên WP"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={"seo-pill-btn " + (filterStatus === k ? "active" : "")}
                onClick={() => setFilterStatus(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div className="seo-topbar-actions">
          <button
            type="button"
            className="primary"
            onClick={startNewPost}
            disabled={busy || uploading}
          >
            <Plus size={16} />
            Viết bài SEO mới
          </button>
          {manage && (
            <>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                // @ts-expect-error webkitdirectory is supported in Chrome/Edge/Safari
                webkitdirectory=""
                style={{ display: "none" }}
                onChange={(e) => handleImportHtmlFolder(e.target.files)}
              />
              <button
                type="button"
                className="secondary"
                disabled={busy || uploading}
                onClick={() => folderInputRef.current?.click()}
              >
                <FolderUp size={16} />
                Nhập thư mục HTML + Ảnh
              </button>
            </>
          )}
        </div>
      </div>

      {uploadNote && <div className="seo-info-banner">{uploadNote}</div>}
      {error && <div className="inline-error">{error}</div>}
      {publishFeedback && (
        <div className="seo-success-banner">
          <CheckCircle2 size={18} />
          <span>{publishFeedback}</span>
        </div>
      )}

      <div className="seo-layout">
        {/* Left Article List */}
        <aside className="panel seo-list-col">
          <input
            type="search"
            placeholder="Tìm tiêu đề, từ khóa, tác giả..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="seo-list">
            {filteredPosts.length === 0 && (
              <p className="muted">Chưa có bài viết SEO nào trong bộ lọc này.</p>
            )}
            {filteredPosts.map((p) => {
              const st = STATUS_META[p.status];
              const isSelected = activeId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={"seo-list-item " + (isSelected ? "selected" : "")}
                  onClick={() => selectPost(p)}
                >
                  <div className="seo-list-head">
                    <span className={"pill " + st.cls}>{st.label}</span>
                    {p.source === "folder_html" && (
                      <span className="pill todo">Folder HTML</span>
                    )}
                  </div>
                  <strong>{p.title}</strong>
                  <small className="muted">
                    {p.authorName} · {p.images.length} ảnh
                    {p.focusKeyphrase ? ` · KW: ${p.focusKeyphrase}` : ""}
                  </small>
                  {p.wpPostUrl && (
                    <span className="seo-wp-tag">
                      <Globe size={12} /> WP #{p.wpPostId}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Editor & Publish Workspace */}
        <section className="panel seo-editor-col">
          <div className="seo-editor-header">
            <div>
              <h2>
                <FileText size={20} />
                {activePost ? `Chỉnh sửa: ${activePost.id}` : "Soạn bài viết SEO mới"}
              </h2>
              {activePost && (
                <span className={"pill " + STATUS_META[activePost.status].cls}>
                  {STATUS_META[activePost.status].label}
                </span>
              )}
            </div>
            <div className="seo-mode-tabs">
              <button
                type="button"
                className={editorMode === "code" ? "active" : ""}
                onClick={() => setEditorMode("code")}
              >
                <Code2 size={15} /> Soạn nội dung
              </button>
              <button
                type="button"
                className={editorMode === "preview" ? "active" : ""}
                onClick={() => setEditorMode("preview")}
              >
                <Eye size={15} /> Xem trước
              </button>
            </div>
          </div>

          {activePost?.status === "changes" && activePost.reviewNote && (
            <div className="seo-changes-banner">
              <MessageSquareWarning size={18} />
              <div>
                <strong>Admin yêu cầu chỉnh sửa:</strong>
                <p>{activePost.reviewNote}</p>
              </div>
            </div>
          )}

          {activePost?.wpPostUrl && (
            <div className="seo-live-link">
              <Globe size={16} />
              <span>
                Link WordPress ({activePost.wpStatus === "publish" ? "Đã công khai" : "Bản nháp"}):
              </span>
              <a href={activePost.wpPostUrl} target="_blank" rel="noreferrer">
                {activePost.wpPostUrl} <ExternalLink size={13} />
              </a>
            </div>
          )}

          {/* Core Post Fields */}
          <div className="seo-form-grid">
            <label>
              Tiêu đề bài viết (H1) *
              <input
                value={draft.title}
                disabled={!canEditCurrent}
                onChange={(e) => {
                  const val = e.target.value;
                  setDraft((d) => ({
                    ...d,
                    title: val,
                    slug: d.id ? d.slug : slugifyVi(val),
                    seoTitle: d.seoTitle || val.slice(0, 65),
                  }));
                }}
                placeholder="VD: Khóa học Tin học văn phòng Long Thành chuẩn thực hành..."
              />
            </label>
            <label>
              Đường dẫn tĩnh (URL Slug)
              <input
                value={draft.slug}
                disabled={!canEditCurrent}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, slug: slugifyVi(e.target.value) }))
                }
                placeholder="khoa-hoc-tin-hoc-van-phong-long-thanh"
              />
            </label>
            <label>
              Gắn với công việc / Deadline (tùy chọn)
              <select
                value={draft.taskId || ""}
                disabled={!canEditCurrent}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, taskId: e.target.value || null }))
                }
              >
                <option value="">-- Không gắn công việc --</option>
                {selectableTasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.channel}] {t.title}
                    {t.dueDate ? ` (Hạn ${t.dueDate})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Thẻ bài viết (Tags, ngăn cách bằng dấu phẩy)
              <input
                value={draft.tagNamesText}
                disabled={!canEditCurrent}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, tagNamesText: e.target.value }))
                }
                placeholder="tin học long thành, học excel, sao việt"
              />
            </label>
          </div>

          {/* Formatting Toolbar & Editor/Preview */}
          {editorMode === "code" ? (
            <div className="seo-editor-box">
              {canEditCurrent && (
                <div className="seo-toolbar">
                  <button
                    type="button"
                    onClick={() => insertSnippet("\n<h2>", "</h2>\n", "Tiêu đề mục H2")}
                  >
                    H2
                  </button>
                  <button
                    type="button"
                    onClick={() => insertSnippet("\n<h3>", "</h3>\n", "Tiêu đề phụ H3")}
                  >
                    H3
                  </button>
                  <button
                    type="button"
                    onClick={() => insertSnippet("<strong>", "</strong>", "Chữ đậm")}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => insertSnippet("<em>", "</em>", "Chữ nghiêng")}
                  >
                    <em>I</em>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      insertSnippet(
                        "\n<ul>\n  <li>",
                        "</li>\n  <li>Mục tiếp theo</li>\n</ul>\n",
                        "Ý chính 1",
                      )
                    }
                  >
                    • Danh sách
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      insertSnippet(
                        '<a href="https://www.tinhocsaoviet.com" target="_blank" rel="noopener">',
                        "</a>",
                        "Trung Tâm Tin Học Sao Việt",
                      )
                    }
                  >
                    Link
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      insertSnippet(
                        '\n<p><strong>Trung Tâm Tin Học Sao Việt – Cơ sở Long Thành</strong><br/>Địa chỉ: Số 72 Đinh Bộ Lĩnh, phường Long Thành, TP. Đồng Nai<br/>Hotline: 0812 114 345 · 0898 998 390<br/>Website: <a href="https://www.tinhocsaoviet.com">https://www.tinhocsaoviet.com</a></p>\n',
                      )
                    }
                  >
                    + Chèn liên hệ Long Thành
                  </button>
                </div>
              )}
              <textarea
                ref={textareaRef}
                rows={13}
                disabled={!canEditCurrent}
                value={draft.contentHtml}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, contentHtml: e.target.value }))
                }
                placeholder="Nhập nội dung HTML chuẩn SEO (H2, H3, đoạn văn, ảnh minh họa)..."
              />
            </div>
          ) : (
            <div className="seo-preview-box">
              {draft.featuredImageId && (
                <img
                  className="seo-preview-cover"
                  src={`/api/seo/image?id=${draft.featuredImageId}`}
                  alt={
                    draft.images.find((i) => i.id === draft.featuredImageId)
                      ?.alt || draft.title
                  }
                />
              )}
              <h1>{draft.title || "(Chưa có tiêu đề)"}</h1>
              <div
                className="seo-preview-html"
                dangerouslySetInnerHTML={{
                  __html: sanitizeSeoHtml(draft.contentHtml),
                }}
              />
            </div>
          )}

          {/* Image Manager */}
          <div className="seo-section">
            <div className="section-head">
              <h3>
                <ImageIcon size={17} /> Hình ảnh trong bài ({draft.images.length})
              </h3>
              {canEditCurrent && (
                <>
                  <input
                    ref={imgInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => handleUploadImages(e.target.files)}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={uploading}
                    onClick={() => imgInputRef.current?.click()}
                  >
                    <Upload size={15} />
                    Tải ảnh từ máy tính
                  </button>
                </>
              )}
            </div>
            {draft.images.length === 0 ? (
              <p className="muted">
                Chưa có ảnh nào. Tải ảnh từ máy tính để chọn làm Ảnh đại diện và
                chèn vào bài viết.
              </p>
            ) : (
              <div className="seo-image-grid">
                {draft.images.map((img) => {
                  const isFeatured = draft.featuredImageId === img.id;
                  return (
                    <div
                      key={img.id}
                      className={"seo-img-card " + (isFeatured ? "featured" : "")}
                    >
                      <img src={`/api/seo/image?id=${img.id}`} alt={img.alt || img.name} />
                      <div className="seo-img-meta">
                        <small title={img.name}>{img.name}</small>
                        <input
                          value={img.alt}
                          disabled={!canEditCurrent}
                          placeholder="Nhập Alt Text chuẩn SEO..."
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((d) => ({
                              ...d,
                              images: d.images.map((x) =>
                                x.id === img.id ? { ...x, alt: val } : x,
                              ),
                            }));
                          }}
                        />
                        {canEditCurrent && (
                          <div className="seo-img-btns">
                            <button
                              type="button"
                              className={isFeatured ? "primary" : "secondary"}
                              onClick={() =>
                                setDraft((d) => ({ ...d, featuredImageId: img.id }))
                              }
                            >
                              <Star size={13} />
                              {isFeatured ? "Ảnh đại diện" : "Chọn bìa"}
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => {
                                const safeAlt = (img.alt || draft.title || img.name).replace(
                                  /"/g,
                                  "",
                                );
                                insertSnippet(
                                  `\n<figure><img src="/api/seo/image?id=${img.id}" alt="${safeAlt}" /><figcaption>${safeAlt}</figcaption></figure>\n`,
                                );
                                setEditorMode("code");
                                onToast("Đã chèn ảnh vào bài viết");
                              }}
                            >
                              Chèn bài
                            </button>
                            <button
                              type="button"
                              className="secondary danger-btn"
                              onClick={() =>
                                setDraft((d) => ({
                                  ...d,
                                  images: d.images.filter((x) => x.id !== img.id),
                                  featuredImageId:
                                    d.featuredImageId === img.id
                                      ? null
                                      : d.featuredImageId,
                                }))
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Yoast SEO Metadata + Live Preflight */}
          <div className="seo-two-col">
            <div className="seo-section">
              <h3>Thiết lập Yoast SEO</h3>
              <label>
                Từ khóa chính (Focus Keyphrase)
                <input
                  value={draft.focusKeyphrase}
                  disabled={!canEditCurrent}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, focusKeyphrase: e.target.value }))
                  }
                  placeholder="VD: học tin học văn phòng long thành"
                />
              </label>
              <label>
                Tiêu đề SEO (Yoast Title · {(draft.seoTitle || draft.title).length}/65 ký tự)
                <input
                  value={draft.seoTitle}
                  disabled={!canEditCurrent}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, seoTitle: e.target.value }))
                  }
                  placeholder="Tiêu đề hiển thị trên Google (40–65 ký tự)"
                />
              </label>
              <label>
                Mô tả Meta (Yoast Meta Description · {draft.metaDescription.length}/165 ký tự)
                <textarea
                  rows={3}
                  disabled={!canEditCurrent}
                  value={draft.metaDescription}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, metaDescription: e.target.value }))
                  }
                  placeholder="Mô tả ngắn gọn, hấp dẫn chứa từ khóa chính (120–165 ký tự)..."
                />
              </label>
            </div>

            <div className="seo-section">
              <div className="section-head">
                <h3>Kiểm tra chuẩn SEO &amp; Sao Việt</h3>
                <span
                  className={
                    "pill " +
                    (preflight.hasBlockingBrandError
                      ? "changes"
                      : preflight.score >= 80
                        ? "done"
                        : "review")
                  }
                >
                  Điểm SEO: {preflight.score}%
                </span>
              </div>
              <div className="seo-check-list">
                {preflight.items.map((ck) => (
                  <div key={ck.id} className={"seo-check-item " + ck.level}>
                    {ck.level === "pass" ? (
                      <CheckCircle2 size={16} />
                    ) : ck.level === "error" ? (
                      <XCircle size={16} />
                    ) : (
                      <AlertTriangle size={16} />
                    )}
                    <div>
                      <strong>{ck.label}</strong>
                      <small>{ck.detail}</small>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Save / Submit Actions */}
          <div className="seo-action-bar">
            {canEditCurrent && (
              <>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !draft.title.trim()}
                  onClick={() => savePost(false)}
                >
                  <Save size={16} />
                  {busy ? "Đang lưu..." : "Lưu nháp lên MKT-LongThanh"}
                </button>
                {!manage && (
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      busy ||
                      !draft.title.trim() ||
                      preflight.hasBlockingBrandError
                    }
                    onClick={() => savePost(true)}
                  >
                    <Send size={16} />
                    Gửi Admin duyệt
                  </button>
                )}
              </>
            )}
            {activePost && (manage || activePost.status === "draft") && (
              <button
                type="button"
                className="secondary danger-btn"
                disabled={busy}
                onClick={handleDeletePost}
              >
                <Trash2 size={15} />
                Xóa bài
              </button>
            )}
          </div>

          {/* Admin Review & WordPress Publish Box (always visible for Admin) */}
          {manage && (
            <div className="seo-wp-publish-box">
              <h3>
                <Globe size={18} /> Duyệt bài &amp; Xuất bản lên WordPress (Admin)
              </h3>

              {/* Review row (when viewing a saved post) */}
              {activePost && (
                <div className="seo-review-row">
                  <input
                    value={reviewNoteInput}
                    onChange={(e) => setReviewNoteInput(e.target.value)}
                    placeholder="Ghi chú duyệt bài hoặc yêu cầu chỉnh sửa gửi nhân viên..."
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => handleReview("approved")}
                  >
                    <Check size={15} /> Duyệt bài
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => handleReview("changes")}
                  >
                    <MessageSquareWarning size={15} /> Yêu cầu sửa
                  </button>
                </div>
              )}

              {/* WordPress site picker & categories */}
              {wpSites.length === 0 ? (
                <div className="seo-wp-empty">
                  <span>
                    Chưa cấu hình tài khoản &amp; Application Password WordPress.
                  </span>
                  <button
                    type="button"
                    className="primary"
                    onClick={onGoSettings}
                  >
                    Cấu hình WordPress ngay
                  </button>
                </div>
              ) : (
                <>
                  <div className="seo-wp-controls">
                    <label>
                      Website WordPress đích
                      <select
                        value={selectedWpSiteId}
                        onChange={(e) => {
                          setSelectedWpSiteId(e.target.value);
                          setWpCats([]);
                        }}
                      >
                        {wpSites.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.url})
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="secondary"
                      disabled={loadingCats || !selectedWpSiteId}
                      onClick={() => loadCategoriesFromWp(selectedWpSiteId)}
                    >
                      <RefreshCw
                        size={15}
                        className={loadingCats ? "spin" : ""}
                      />
                      {loadingCats ? "Đang tải..." : "Tải Chuyên mục WP"}
                    </button>
                  </div>

                  {wpCats.length > 0 && (
                    <div className="seo-wp-cats">
                      <span>Chọn chuyên mục WordPress:</span>
                      <div className="seo-cat-chips">
                        {wpCats.map((cat) => {
                          const checked = draft.categoryIds.includes(cat.id);
                          return (
                            <label key={cat.id} className="seo-cat-chip">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setDraft((d) => ({
                                    ...d,
                                    categoryIds: checked
                                      ? d.categoryIds.filter((x) => x !== cat.id)
                                      : [...d.categoryIds, cat.id],
                                  }))
                                }
                              />
                              <span>{cat.name}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="seo-wp-publish-btns">
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy || !draft.title.trim() || preflight.hasBlockingBrandError}
                      onClick={() => handlePublishWordPress("draft")}
                    >
                      <Save size={16} />
                      {busy
                        ? "Đang đẩy lên WP..."
                        : "Đẩy thành Bản nháp trên WordPress"}
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !draft.title.trim() || preflight.hasBlockingBrandError}
                      onClick={() => handlePublishWordPress("publish")}
                    >
                      <Globe size={16} />
                      {busy
                        ? "Đang xuất bản..."
                        : activePost?.wpPostId &&
                            activePost.wpSiteId === selectedWpSiteId
                          ? "Cập nhật bài đã đăng trên WordPress"
                          : "Xuất bản công khai lên WordPress"}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
