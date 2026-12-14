import { type LabelColor } from "@shared/index";
import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import { documentMemberModel } from "../document-sharing/document-member.model";
import { documentModel } from "../documents/document.model";
import { listedInAll, readableBy } from "../documents/document.repository";
import { documentLabelModel } from "./document-label.model";
import { LabelEntity } from "./label.entity";
import { labelModel } from "./label.model";
import { type DatabaseExecutor } from "~/libs/packages/database/database";

type OwnedLabel = { id: string; userId: string };

// The one place a name becomes its key (ADR-0031, decision 1): NFC, then
// lowercased in JS, so "Работа" and "работа" meet whatever the database's
// collation.
const toNameKey = (name: string): string => name.normalize("NFC").toLowerCase();

// How many documents of the user's "All documents" list carry each of
// their labels (or only `labelId`): theirs or one they are a member of,
// neither archived nor in Trash (ADR-0013, decision 1), by the list's own
// condition (listedInAll), so a count equals the list's `total` with that
// label as its filter. A link to a document the user lost access to stays
// and is not counted (ADR-0031, decision 1). One grouped join for the whole
// set rather than a count per label: per label, 100 labels cost about
// 30 ms and PostgreSQL's JIT on top (bench:document-labels, ADR-0031,
// «Замер»). A label with no counted document has no row here.
const documentCountsOf = (
  { labelId, userId }: { labelId?: string; userId: string },
  executor: DatabaseExecutor,
) => {
  return executor
    .select({
      labelId: documentLabelModel.labelId,
      documentCount: sql<number>`count(*)::int`.as("document_count"),
    })
    .from(documentLabelModel)
    .innerJoin(
      documentModel,
      eq(documentModel.id, documentLabelModel.documentId),
    )
    .where(
      and(
        eq(documentLabelModel.userId, userId),
        labelId === undefined
          ? undefined
          : eq(documentLabelModel.labelId, labelId),
        listedInAll(userId),
      ),
    )
    .groupBy(documentLabelModel.labelId)
    .as("label_document_counts");
};

const labelColumns = (counts: ReturnType<typeof documentCountsOf>) => ({
  id: labelModel.id,
  userId: labelModel.userId,
  name: labelModel.name,
  color: labelModel.color,
  createdAt: labelModel.createdAt,
  updatedAt: labelModel.updatedAt,
  documentCount: sql<number>`coalesce(${counts.documentCount}, 0)`,
});

// Every read and write of a label is scoped by its owner as well as by id
// (ADR-0031, decision 3): a label of someone else has no row for the caller.
// Each method takes the caller's transaction, so the service holds the
// user's lock across several calls.
class LabelRepository {
  private readonly client: DatabaseExecutor;

  public constructor(client: DatabaseExecutor) {
    this.client = client;
  }

  // Serializes every write to one user's set and links (ADR-0031,
  // decision 3): the counts of the limits are read under it.
  public async lockUser(
    userId: string,
    executor: DatabaseExecutor = this.client,
  ): Promise<void> {
    await executor.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`labels:${userId}`}, 0))`,
    );
  }

  public async countOwned(
    userId: string,
    executor: DatabaseExecutor = this.client,
  ): Promise<number> {
    const [row] = await executor
      .select({ total: count() })
      .from(labelModel)
      .where(eq(labelModel.userId, userId));

    return row?.total ?? 0;
  }

  // How many of the user's labels have each colour; a colour no label has
  // is absent.
  public async countColors(
    userId: string,
    executor: DatabaseExecutor = this.client,
  ): Promise<Map<LabelColor, number>> {
    const rows = await executor
      .select({ color: labelModel.color, total: count() })
      .from(labelModel)
      .where(eq(labelModel.userId, userId))
      .groupBy(labelModel.color);

    return new Map(rows.map(({ color, total }) => [color, total]));
  }

  // Whether another label of the user has this name, case aside.
  public async isNameTaken(
    {
      exceptId,
      name,
      userId,
    }: { exceptId?: string; name: string; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<boolean> {
    const [row] = await executor
      .select({ id: labelModel.id })
      .from(labelModel)
      .where(
        and(
          eq(labelModel.userId, userId),
          eq(labelModel.nameKey, toNameKey(name)),
          exceptId === undefined ? undefined : ne(labelModel.id, exceptId),
        ),
      )
      .limit(1);

    return row !== undefined;
  }

  public async create(
    {
      color,
      name,
      userId,
    }: { color: LabelColor; name: string; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<LabelEntity> {
    const [row] = await executor
      .insert(labelModel)
      .values({ color, name, nameKey: toNameKey(name), userId })
      .returning({ id: labelModel.id });

    const created = row
      ? await this.findOwned({ id: row.id, userId }, executor)
      : null;

    if (!created) {
      throw new Error("Inserting a label returned no row.");
    }

    return created;
  }

  // The user's set by name, case aside, then by id.
  public async findAllOwned(
    userId: string,
    executor: DatabaseExecutor = this.client,
  ): Promise<LabelEntity[]> {
    const counts = documentCountsOf({ userId }, executor);
    const rows = await executor
      .select(labelColumns(counts))
      .from(labelModel)
      .leftJoin(counts, eq(counts.labelId, labelModel.id))
      .where(eq(labelModel.userId, userId))
      .orderBy(asc(labelModel.nameKey), asc(labelModel.id));

    return rows.map((row) => LabelEntity.initialize(row));
  }

  // The label when the user owns it; null for anyone else's or a missing id.
  public async findOwned(
    { id, userId }: OwnedLabel,
    executor: DatabaseExecutor = this.client,
  ): Promise<LabelEntity | null> {
    const counts = documentCountsOf({ labelId: id, userId }, executor);
    const [row] = await executor
      .select(labelColumns(counts))
      .from(labelModel)
      .leftJoin(counts, eq(counts.labelId, labelModel.id))
      .where(and(eq(labelModel.id, id), eq(labelModel.userId, userId)));

    return row ? LabelEntity.initialize(row) : null;
  }

  // false when the user owns no label with this id.
  public async update(
    {
      color,
      id,
      name,
      userId,
    }: OwnedLabel & {
      color?: LabelColor | undefined;
      name?: string | undefined;
    },
    executor: DatabaseExecutor = this.client,
  ): Promise<boolean> {
    const rows = await executor
      .update(labelModel)
      .set({
        ...(name === undefined ? {} : { name, nameKey: toNameKey(name) }),
        ...(color === undefined ? {} : { color }),
        updatedAt: sql`now()`,
      })
      .where(and(eq(labelModel.id, id), eq(labelModel.userId, userId)))
      .returning({ id: labelModel.id });

    return rows.length > 0;
  }

  // Its links go by cascade. false when the user owns no label with this id.
  public async delete(
    { id, userId }: OwnedLabel,
    executor: DatabaseExecutor = this.client,
  ): Promise<boolean> {
    const rows = await executor
      .delete(labelModel)
      .where(and(eq(labelModel.id, id), eq(labelModel.userId, userId)))
      .returning({ id: labelModel.id });

    return rows.length > 0;
  }

  // The documents among `ids` the user may read now (`readableBy`: the
  // owner in any state, a member while it is not in Trash), with whether
  // each is in Trash. FOR KEY SHARE keeps them from being deleted for good
  // until the transaction ends, as the links' foreign key would; it does
  // not block a write of the document.
  public async findReadableDocuments(
    { ids, userId }: { ids: readonly string[]; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<{ id: string; isTrashed: boolean }[]> {
    const rows = await executor
      .select({ id: documentModel.id, trashedAt: documentModel.trashedAt })
      .from(documentModel)
      .leftJoin(
        documentMemberModel,
        and(
          eq(documentMemberModel.documentId, documentModel.id),
          eq(documentMemberModel.userId, userId),
        ),
      )
      .where(and(inArray(documentModel.id, [...ids]), readableBy(userId)))
      .orderBy(documentModel.id)
      .for("key share", { of: documentModel });

    return rows.map(({ id, trashedAt }) => ({
      id,
      isTrashed: trashedAt !== null,
    }));
  }

  // Whether one of these documents already carries the most labels of the
  // user, not counting this label (on it, a repeat is not one more).
  public async hasFullDocument(
    {
      documentIds,
      labelId,
      userId,
    }: { documentIds: readonly string[]; labelId: string; userId: string },
    max: number,
    executor: DatabaseExecutor = this.client,
  ): Promise<boolean> {
    const [row] = await executor
      .select({ documentId: documentLabelModel.documentId })
      .from(documentLabelModel)
      .where(
        and(
          eq(documentLabelModel.userId, userId),
          inArray(documentLabelModel.documentId, [...documentIds]),
          ne(documentLabelModel.labelId, labelId),
        ),
      )
      .groupBy(documentLabelModel.documentId)
      .having(sql`count(*) >= ${max}`)
      .limit(1);

    return row !== undefined;
  }

  // A link already there is left alone.
  public async addDocuments(
    {
      documentIds,
      labelId,
      userId,
    }: { documentIds: readonly string[]; labelId: string; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<void> {
    await executor
      .insert(documentLabelModel)
      .values(
        documentIds.map((documentId) => ({ documentId, labelId, userId })),
      )
      .onConflictDoNothing();
  }

  // A link that is not there is no error.
  public async removeDocuments(
    {
      documentIds,
      labelId,
      userId,
    }: { documentIds: readonly string[]; labelId: string; userId: string },
    executor: DatabaseExecutor = this.client,
  ): Promise<void> {
    await executor
      .delete(documentLabelModel)
      .where(
        and(
          eq(documentLabelModel.labelId, labelId),
          eq(documentLabelModel.userId, userId),
          inArray(documentLabelModel.documentId, [...documentIds]),
        ),
      );
  }
}

export { LabelRepository };
