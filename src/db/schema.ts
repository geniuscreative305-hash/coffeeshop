import {
  pgTable,
  serial,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  pgEnum,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

// Enums
export const discountTypeEnum = pgEnum("discount_type", ["percentage", "fixed"]);
export const orderTypeEnum = pgEnum("order_type", ["Dine-In", "Pickup", "Delivery"]);
export const paymentMethodEnum = pgEnum("payment_method", ["Cash", "QRIS", "Transfer"]);
export const orderStatusEnum = pgEnum("order_status", [
  "AWAITING_PAYMENT",
  "Pending",
  "Brewing",
  "Ready",
  "Completed",
  "Cancelled",
]);
export const paymentStatusEnum = pgEnum("payment_status", [
  "UNPAID",
  "PENDING_PAYMENT",
  "PAID",
  "FAILED",
  "EXPIRED",
  "REFUNDED",
]);
export const paymentTxStatusEnum = pgEnum("payment_tx_status", [
  "PENDING",
  "SETTLEMENT",
  "CANCELLED",
  "EXPIRED",
  "DENY",
  "FAILURE",
]);

// Types for JSONB columns
export interface OrderItemVariant {
  group_name: string;
  option_name: string;
  additional_price: number;
}

export interface OrderItemJson {
  product_id: number;
  name: string;
  category_name: string;
  qty: number;
  base_price: number;
  selected_variants: OrderItemVariant[];
  item_total: number;
}

export interface AuditDetailsJson {
  before?: unknown;
  after?: unknown;
  note?: string;
}

// 1. categories
export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 120 }).notNull(),
  slug: varchar("slug", { length: 140 }).notNull().unique(),
  iconName: varchar("icon_name", { length: 64 }).notNull().default("Coffee"),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

// 2. products
export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  categoryId: integer("category_id")
    .notNull()
    .references(() => categories.id, { onDelete: "restrict" }),
  name: varchar("name", { length: 180 }).notNull(),
  slug: varchar("slug", { length: 200 }).notNull().unique(),
  description: text("description").notNull().default(""),
  price: integer("price").notNull(),
  discountPrice: integer("discount_price"),
  imageUrl: text("image_url").notNull(),
  badgeLabel: varchar("badge_label", { length: 64 }),
  isLimitedStock: boolean("is_limited_stock").notNull().default(false),
  dailyQuota: integer("daily_quota").notNull().default(0),
  remainingStock: integer("remaining_stock").notNull().default(0),
  isAvailable: boolean("is_available").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 3. product_variants
export const productVariants = pgTable("product_variants", {
  id: serial("id").primaryKey(),
  productId: integer("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  groupName: varchar("group_name", { length: 100 }).notNull(),
  optionName: varchar("option_name", { length: 120 }).notNull(),
  additionalPrice: integer("additional_price").notNull().default(0),
  isRequired: boolean("is_required").notNull().default(false),
});

// 4. cafe_tables
export const cafeTables = pgTable("cafe_tables", {
  id: serial("id").primaryKey(),
  tableNumber: varchar("table_number", { length: 32 }).notNull().unique(),
  qrToken: varchar("qr_token", { length: 128 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
});

// 5. promos
export const promos = pgTable("promos", {
  id: serial("id").primaryKey(),
  title: varchar("title", { length: 180 }).notNull(),
  subtitle: varchar("subtitle", { length: 255 }).notNull().default(""),
  discountText: varchar("discount_text", { length: 80 }).notNull().default(""),
  bannerImageUrl: text("banner_image_url").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  validUntil: timestamp("valid_until", { withTimezone: true }),
});

// 6. vouchers
export const vouchers = pgTable("vouchers", {
  id: serial("id").primaryKey(),
  code: varchar("code", { length: 64 }).notNull().unique(),
  discountType: discountTypeEnum("discount_type").notNull(),
  discountValue: integer("discount_value").notNull(),
  minOrderAmount: integer("min_order_amount").notNull().default(0),
  maxDiscountAmount: integer("max_discount_amount"),
  usageLimit: integer("usage_limit"),
  usedCount: integer("used_count").notNull().default(0),
  validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
  validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
});

// 7. orders
export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  orderCode: varchar("order_code", { length: 32 }).notNull().unique(),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  customerNameMasked: varchar("customer_name_masked", { length: 150 }),
  customerPhoneMasked: varchar("customer_phone_masked", { length: 64 }),
  orderType: orderTypeEnum("order_type").notNull().default("Dine-In"),
  tableNumber: varchar("table_number", { length: 32 }),
  itemsJson: jsonb("items_json").$type<OrderItemJson[]>().notNull(),
  subtotal: integer("subtotal").notNull(),
  voucherCode: varchar("voucher_code", { length: 64 }),
  discountAmount: integer("discount_amount").notNull().default(0),
  totalAmount: integer("total_amount").notNull(),
  paymentMethod: paymentMethodEnum("payment_method").notNull().default("Cash"),
  paymentStatus: paymentStatusEnum("payment_status").notNull().default("UNPAID"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  paymentExpiresAt: timestamp("payment_expires_at", { withTimezone: true }),
  idempotencyKey: varchar("idempotency_key", { length: 120 }).unique(),
  orderStatus: orderStatusEnum("order_status").notNull().default("Pending"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 8. payment_transactions (One-to-Many with orders)
export const paymentTransactions = pgTable("payment_transactions", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  midtransOrderId: varchar("midtrans_order_id", { length: 64 }).notNull().unique(),
  attemptNumber: integer("attempt_number").notNull().default(1),
  snapToken: text("snap_token"),
  snapRedirectUrl: text("snap_redirect_url"),
  gatewayTransactionId: varchar("gateway_transaction_id", { length: 120 }),
  paymentChannel: varchar("payment_channel", { length: 64 }),
  grossAmount: integer("gross_amount").notNull(),
  status: paymentTxStatusEnum("status").notNull().default("PENDING"),
  rawWebhookJson: jsonb("raw_webhook_json").$type<Record<string, unknown> | null>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// 9. audit_logs
export const auditLogs = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  actorName: varchar("actor_name", { length: 120 }).notNull(),
  actionType: varchar("action_type", { length: 64 }).notNull(),
  targetEntity: varchar("target_entity", { length: 120 }).notNull(),
  detailsJson: jsonb("details_json").$type<AuditDetailsJson>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 10. store_settings
export const storeSettings = pgTable("store_settings", {
  id: integer("id").primaryKey().default(1),
  cafeName: varchar("cafe_name", { length: 160 }).notNull(),
  tagline: varchar("tagline", { length: 255 }).notNull(),
  address: text("address").notNull(),
  mapsEmbedUrl: text("maps_embed_url").notNull(),
  openingHours: varchar("opening_hours", { length: 160 }).notNull(),
  whatsappNumber: varchar("whatsapp_number", { length: 40 }).notNull(),
  isOpenNow: boolean("is_open_now").notNull().default(true),
});

// 11. admin_users
export const adminUsers = pgTable("admin_users", {
  id: serial("id").primaryKey(),
  email: varchar("email", { length: 160 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 12. security_audit_logs
export const securityAuditLogs = pgTable("security_audit_logs", {
  id: serial("id").primaryKey(),
  eventType: varchar("event_type", { length: 64 }).notNull(),
  ipAddress: varchar("ip_address", { length: 64 }).notNull(),
  userAgent: text("user_agent").notNull().default(""),
  requestPath: varchar("request_path", { length: 255 }).notNull(),
  payloadSnippet: varchar("payload_snippet", { length: 255 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 13. blocked_ips
export const blockedIps = pgTable("blocked_ips", {
  id: serial("id").primaryKey(),
  ipAddress: varchar("ip_address", { length: 64 }).notNull().unique(),
  reason: varchar("reason", { length: 255 }).notNull(),
  blockedUntil: timestamp("blocked_until", { withTimezone: true }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 14. admin_sessions
export const adminSessions = pgTable("admin_sessions", {
  id: varchar("id", { length: 64 }).primaryKey(),
  adminIdentifier: varchar("admin_identifier", { length: 160 }).notNull(),
  deviceInfo: text("device_info").notNull().default("Unknown Device"),
  ipAddress: varchar("ip_address", { length: 64 }).notNull().default("unknown"),
  isRevoked: boolean("is_revoked").notNull().default(false),
  lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Relations
export const categoriesRelations = relations(categories, ({ many }) => ({
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, {
    fields: [products.categoryId],
    references: [categories.id],
  }),
  variants: many(productVariants),
}));

export const productVariantsRelations = relations(productVariants, ({ one }) => ({
  product: one(products, {
    fields: [productVariants.productId],
    references: [products.id],
  }),
}));

export const ordersRelations = relations(orders, ({ many }) => ({
  paymentTransactions: many(paymentTransactions),
}));

export const paymentTransactionsRelations = relations(paymentTransactions, ({ one }) => ({
  order: one(orders, {
    fields: [paymentTransactions.orderId],
    references: [orders.id],
  }),
}));
