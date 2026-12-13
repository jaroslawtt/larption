import { type LabelColor } from "@shared/index";
import { sql } from "drizzle-orm";
import {
  check,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
// The model file, not the users barrel: drizzle-kit loads models in Node
// and the barrel pulls in the database client, which reads Bun.env
// (ADR-0005).
import { userModel } from "../users/user.model";

// A personal label of one user (ADR-0031, decision 1): nobody else ever
// reads it. Deleting the account deletes the set.
const labelModel = pgTable(
  "labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => userModel.id, { onDelete: "cascade" }),
    // As the user typed it, trimmed.
    name: text("name").notNull(),
    // `name` in NFC and lowercased by the label repository, the one place
    // that writes it: the database's lower() depends on its collation and,
    // under C, leaves "Работа" apart from "работа".
    nameKey: text("name_key").notNull(),
    // text with a check rather than a pg enum: a new colour is one migration
    // that replaces the check, with no ALTER TYPE. The values are
    // LABEL_COLORS.
    color: text("color").$type<LabelColor>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // A name once per set, case aside; it also reads the set in name order.
    unique("labels_user_id_name_key_unique").on(table.userId, table.nameKey),
    // The target of document_labels' composite foreign key (label_id,
    // user_id): a link's user is always its label's owner.
    unique("labels_id_user_id_unique").on(table.id, table.userId),
    check(
      "labels_color_valid",
      sql`${table.color} in ('gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple')`,
    ),
  ],
);

export { labelModel };
