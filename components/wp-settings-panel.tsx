"use client";
import { useState, type FormEvent } from "react";
import {
  Globe,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  KeyRound,
  RefreshCw,
  Copy,
  Check,
  Pencil,
} from "lucide-react";
import type { SafeWpSite } from "@/lib/types";

const YOAST_REST_SNIPPET = `// 1) Hỗ trợ hosting LiteSpeed/Apache không cần sửa .htaccess (nhận X-WP-Authorization):
add_filter('determine_current_user', function ($user_id) {
  if ($user_id) return $user_id;
  $hdr = $_SERVER['HTTP_X_WP_AUTHORIZATION'] ?? '';
  if (stripos($hdr, 'Basic ') === 0 && empty($_SERVER['PHP_AUTH_USER'])) {
    $dec = base64_decode(substr($hdr, 6));
    if ($dec && strpos($dec, ':') !== false) {
      list($_SERVER['PHP_AUTH_USER'], $_SERVER['PHP_AUTH_PW']) = explode(':', $dec, 2);
      return wp_validate_application_password($user_id);
    }
  }
  return $user_id;
}, 15);

// 2) Cho phép Yoast SEO nhận Title, Meta Description & Focus Keyphrase qua REST API:
add_action('init', function () {
  foreach (['_yoast_wpseo_title', '_yoast_wpseo_metadesc', '_yoast_wpseo_focuskw'] as $key) {
    register_post_meta('post', $key, [
      'show_in_rest'  => true,
      'single'        => true,
      'type'          => 'string',
      'auth_callback' => function () { return current_user_can('edit_posts'); },
    ]);
  }
});`;

export function WpSettingsPanel({
  sites,
  onReload,
  onToast,
}: {
  sites: SafeWpSite[];
  onReload: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("https://www.tinhocsaoviet.com");
  const [username, setUsername] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [isDefault, setIsDefault] = useState(true);
  const [showForm, setShowForm] = useState(sites.length === 0);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [showSnippet, setShowSnippet] = useState(false);
  const [copied, setCopied] = useState(false);

  function startNew() {
    setEditingId(null);
    setName("");
    setUrl("https://www.tinhocsaoviet.com");
    setUsername("");
    setAppPassword("");
    setIsDefault(sites.length === 0);
    setError("");
    setShowForm(true);
  }

  function startEdit(site: SafeWpSite) {
    setEditingId(site.id);
    setName(site.name);
    setUrl(site.url);
    setUsername(site.username);
    setAppPassword("");
    setIsDefault(site.isDefault);
    setError("");
    setShowForm(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/wordpress/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "saveSite",
          payload: {
            ...(editingId ? { id: editingId } : {}),
            name,
            url,
            username,
            ...(appPassword.trim() ? { appPassword: appPassword.trim() } : {}),
            isDefault,
          },
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Không thể lưu cấu hình WordPress.");
      await onReload();
      setShowForm(false);
      setEditingId(null);
      setAppPassword("");
      onToast("Đã lưu & mã hóa kết nối WordPress");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTest(siteId: string) {
    setTestingId(siteId);
    setError("");
    try {
      const r = await fetch("/api/wordpress/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "testSite", payload: { id: siteId } }),
      });
      const d = await r.json();
      await onReload();
      if (!r.ok) {
        setTestNote((prev) => ({
          ...prev,
          [siteId]: d.error || "Kết nối thất bại",
        }));
        return;
      }
      setTestNote((prev) => ({
        ...prev,
        [siteId]: `Kết nối thành công (${d.userDisplayName} · ${d.categories?.length || 0} chuyên mục)`,
      }));
      onToast("Kết nối WordPress thành công!");
    } catch (err) {
      setTestNote((prev) => ({ ...prev, [siteId]: (err as Error).message }));
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete(site: SafeWpSite) {
    if (!confirm(`Xóa kết nối WordPress "${site.name}"?`)) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/wordpress/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deleteSite", payload: { id: site.id } }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Không thể xóa kết nối.");
      await onReload();
      onToast("Đã xóa kết nối WordPress");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel settings-card wp-settings-card">
      <div className="wp-head">
        <div>
          <KeyRound size={24} />
          <h2>Kết nối xuất bản WordPress (Yoast SEO)</h2>
          <p>
            Chỉ Chủ trung tâm &amp; Quản lý được xem và xuất bản. Mật khẩu ứng
            dụng (Application Password) được mã hóa AES-256-GCM trên server,
            nhân viên hoàn toàn không nhìn thấy.
          </p>
        </div>
        <button className="secondary" type="button" onClick={startNew}>
          <Plus size={16} />
          Thêm website WP
        </button>
      </div>

      {error && <div className="inline-error">{error}</div>}

      {sites.length > 0 && (
        <div className="wp-site-list">
          {sites.map((site) => (
            <div key={site.id} className="wp-site-row">
              <div className="wp-site-info">
                <div className="wp-site-title">
                  <Globe size={16} />
                  <strong>{site.name}</strong>
                  {site.isDefault && <span className="pill done">Mặc định</span>}
                  {site.lastTestOk ? (
                    <span className="pill approved">
                      <CheckCircle2 size={13} /> Đã kết nối
                    </span>
                  ) : site.lastTestedAt ? (
                    <span className="pill changes">
                      <AlertCircle size={13} /> Lỗi kết nối
                    </span>
                  ) : (
                    <span className="pill todo">Chưa kiểm tra</span>
                  )}
                </div>
                <div className="muted wp-site-meta">
                  {site.url} · Tài khoản: <strong>{site.username}</strong> · App
                  Password: {site.hasPassword ? "•••••••• (đã mã hóa)" : "Chưa có"}
                </div>
                {testNote[site.id] && (
                  <div className="wp-test-note">{testNote[site.id]}</div>
                )}
              </div>
              <div className="wp-site-actions">
                <button
                  className="secondary"
                  type="button"
                  disabled={testingId === site.id}
                  onClick={() => handleTest(site.id)}
                >
                  <RefreshCw
                    size={15}
                    className={testingId === site.id ? "spin" : ""}
                  />
                  {testingId === site.id ? "Đang thử..." : "Kiểm tra"}
                </button>
                <button
                  className="secondary"
                  type="button"
                  onClick={() => startEdit(site)}
                >
                  <Pencil size={15} />
                  Sửa
                </button>
                <button
                  className="secondary danger-btn"
                  type="button"
                  disabled={busy}
                  onClick={() => handleDelete(site)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showForm && (
        <form className="wp-form" onSubmit={handleSave}>
          <h3>
            {editingId ? "Cập nhật kết nối WordPress" : "Thêm website WordPress"}
          </h3>
          <div className="wp-form-grid">
            <label>
              Tên gợi nhớ
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="VD: Tin Học Sao Việt (Web chính)"
                required
              />
            </label>
            <label>
              Địa chỉ website (HTTPS)
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.tinhocsaoviet.com"
                required
              />
            </label>
            <label>
              Tài khoản đăng nhập WordPress (Username)
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin hoặc biên tập viên"
                required
              />
            </label>
            <label>
              Mật khẩu ứng dụng (Application Password)
              <input
                type="password"
                value={appPassword}
                onChange={(e) => setAppPassword(e.target.value)}
                placeholder={
                  editingId
                    ? "Để trống nếu giữ mật khẩu cũ"
                    : "xxxx xxxx xxxx xxxx xxxx xxxx"
                }
                required={!editingId}
              />
            </label>
          </div>
          <label className="wp-checkbox">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
            />
            <span>Đặt làm website mặc định khi xuất bản bài viết SEO</span>
          </label>
          <div className="wp-form-actions">
            <button className="primary" type="submit" disabled={busy}>
              {busy ? "Đang lưu..." : "Lưu & mã hóa kết nối"}
            </button>
            {sites.length > 0 && (
              <button
                className="secondary"
                type="button"
                onClick={() => setShowForm(false)}
              >
                Hủy
              </button>
            )}
          </div>
        </form>
      )}

      <div className="wp-guide-box">
        <button
          type="button"
          className="text-btn"
          onClick={() => setShowSnippet((v) => !v)}
        >
          {showSnippet ? "Ẩn hướng dẫn WordPress & Yoast SEO" : "Xem hướng dẫn tạo Application Password & bật đồng bộ Yoast SEO"}
        </button>
        {showSnippet && (
          <div className="wp-guide-body">
            <ol>
              <li>
                Đăng nhập trang quản trị WordPress → <strong>Thành viên (Users)</strong> →{" "}
                <strong>Hồ sơ (Profile)</strong> → kéo xuống mục{" "}
                <strong>Mật khẩu ứng dụng (Application Passwords)</strong> → đặt tên{" "}
                <code>MKT-LongThanh</code> rồi bấm <strong>Thêm mật khẩu mới</strong>.
              </li>
              <li>
                Copy chuỗi 24 ký tự vừa tạo dán vào ô <strong>Mật khẩu ứng dụng</strong> ở
                trên và bấm <strong>Kiểm tra</strong>.
              </li>
              <li>
                Để WordPress cho phép ghi trực tiếp 3 trường <strong>Yoast SEO</strong>{" "}
                (Focus Keyphrase, SEO Title, Meta Description) qua REST API, thêm đoạn mã
                ngắn sau vào <code>functions.php</code> hoặc plugin <strong>WPCode</strong>:
              </li>
            </ol>
            <div className="wp-snippet-wrap">
              <pre>{YOAST_REST_SNIPPET}</pre>
              <button
                type="button"
                className="secondary"
                onClick={async () => {
                  await navigator.clipboard.writeText(YOAST_REST_SNIPPET);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? "Đã copy" : "Copy mã PHP"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
