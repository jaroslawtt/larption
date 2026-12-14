import {
  foreignKey,
  index,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
// Model files, not the barrels: drizzle-kit loads models in Node and the
// barrels pull in the database client, which reads Bun.env (ADR-0005).
import { documentModel } from "../documents/document.model";
import { labelModel } from "./label.model";

// A user's label on a document (ADR-0031, decision 1). Losing access to the
// document leaves the row in place: every read goes through access and the
// caller's `user_id`, so the row is hidden, and it is back with the access.
// Deleting the document for good, the label or the account deletes it.
const documentLabelModel = pgTable(
  "document_labels",
  {
    labelId: uuid("label_id").notNull(),
    // The label's owner, copied for the queries; the composite foreign key
    // keeps it equal to labels.user_id.
    userId: uuid("user_id").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documentModel.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Serves the filter (label_id = any(...)), a removal and the cascade
    // from a label.
    primaryKey({
      name: "document_labels_pk",
      columns: [table.labelId, table.documentId],
    }),
    foreignKey({
      name: "document_labels_label_user_fk",
      columns: [table.labelId, table.userId],
      foreignColumns: [labelModel.id, labelModel.userId],
    }).onDelete("cascade"),
    // A page's labels, the limit per document and the cascade from a
    // document.
    index("document_labels_document_id_user_id_index").on(
      table.documentId,
      table.userId,
    ),
  ],
);

export { documentLabelModel };
