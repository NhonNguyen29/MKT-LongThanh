export type Role = "owner" | "manager" | "employee";
export type Status =
  "todo" | "doing" | "review" | "changes" | "done" | "paused";
export type Publication = "draft" | "approved" | "delivered" | "published";
export type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  passwordHash: string;
};
export type SafeUser = Omit<User, "passwordHash">;
export type MediaKind = "images" | "videos";
export type MediaItem = {
  id: string;
  year: number;
  month: number; // 1..12
  kind: MediaKind;
  name: string;
  contentType: string;
  sizeBytes: number;
  chunkCount: number;
  uploadedBy: string;
  uploadedById: string;
  uploadedAt: string;
  note?: string;
  taskId?: string | null;
};
export type SeoImage = {
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  alt: string;
  uploadedById: string;
  uploadedAt: string;
  wpMediaId?: number;
  wpSourceUrl?: string;
  wpSiteId?: string;
};
export type SeoPostStatus =
  | "draft"
  | "review"
  | "changes"
  | "approved"
  | "published";
export type SeoPost = {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  contentHtml: string;
  seoTitle: string;
  metaDescription: string;
  focusKeyphrase: string;
  featuredImageId: string | null;
  images: SeoImage[];
  categoryIds: number[];
  tagNames: string[];
  taskId: string | null;
  status: SeoPostStatus;
  reviewNote?: string;
  authorId: string;
  authorName: string;
  source: "editor" | "folder_html";
  wpSiteId?: string | null;
  wpPostId?: number | null;
  wpPostUrl?: string;
  wpStatus?: "draft" | "publish" | null;
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};
export type WpSite = {
  id: string;
  name: string;
  url: string;
  username: string;
  encryptedAppPassword: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string | null;
  lastTestOk?: boolean;
};
export type SafeWpSite = Omit<WpSite, "encryptedAppPassword"> & {
  hasPassword: boolean;
};
export type Task = {
  id: string;
  title: string;
  description: string;
  channel: string;
  priority: "high" | "normal" | "low";
  status: Status;
  publication: Publication;
  assignee: string | null;
  acknowledgedBy?: string | null;
  acknowledgedAt?: string | null;
  dueDate: string | null;
  progress: number;
  publishedUrl: string;
  publishedAt: string | null;
  updatedAt: string;
  version: number;
  archived: boolean;
  deletedAt?: string | null;
  deletedBy?: string | null;
  comments: { id: string; author: string; body: string; at: string }[];
  history?: string[];
  week?: string;
  assignedWeek?: string | null;
  platform?: string;
  assets?: { label: string; url: string }[];
  proofImage?: { url: string; name: string; uploadedAt: string } | null;
  mediaFolder?: { year: number; month: number } | null;
  /** Website article plan: daily deadline "HH:MM" (Vietnam time). */
  deadlineTime?: string | null;
  /** First due date before automatic carry-over. */
  originalDueDate?: string | null;
  /** Article code from the plan, e.g. CN-01. */
  articleCode?: string | null;
  /** Planned class opening date noted in the article. */
  openingDate?: string | null;
};
export type Audit = {
  id: string;
  actor: string;
  message: string;
  at: string;
  taskId?: string;
};
export type State = {
  schemaVersion: 1;
  users: User[];
  tasks: Task[];
  mediaItems?: MediaItem[];
  seoPosts?: SeoPost[];
  wpSites?: WpSite[];
  emailLog?: EmailEvent[];
  sessions: { hash: string; userId: string; expires: number }[];
  attempts: Record<string, { count: number; until: number }>;
  audit: Audit[];
  readNotifications: Record<string, string[]>;
  settings: { reminderTime: string; timezone: string };
};
export type BuildStep = {
  id: string;
  title: string;
  detail: string;
  status: "done" | "doing" | "pending";
  updatedAt: string;
};
export type EmailEvent = {
  id: string;
  key: string;
  kind:
    "assigned" | "review" | "changes" | "done" | "daily" | "manual" | "test";
  recipientId: string;
  taskId?: string;
  status: "pending" | "sending" | "sent" | "failed" | "skipped";
  createdAt: string;
  updatedAt: string;
  error?: string;
};
export type Notification = {
  id: string;
  title: string;
  body: string;
  taskId?: string;
  read: boolean;
};
export type Snapshot = {
  user: SafeUser;
  users: SafeUser[];
  tasks: Task[];
  mediaItems: MediaItem[];
  seoPosts: SeoPost[];
  wpSites: SafeWpSite[];
  trashTasks: Task[];
  audit: Audit[];
  notifications: Notification[];
  today: string;
  week: string;
  platforms: { name: string; url: string; note?: string }[];
  rotation: string[];
  socialCompleted: number;
  socialTarget: number;
  build: BuildStep[];
  settings: State["settings"];
  storage: "local" | "postgres";
  localTest: boolean;
  gmailConfigured: boolean;
  gmailSender: string;
  emailLog: (EmailEvent & { recipientName: string })[];
};
