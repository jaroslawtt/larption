import {
  LABEL_COLORS,
  type LabelColor,
  LabelErrorCode,
  LabelRule,
  type LabelDto,
  type LabelListResponseDto,
} from "@shared/index";
import { type LabelRepository } from "./label.repository";
import { LabelError } from "./libs/exceptions/exceptions";
import {
  type Database,
  type DatabaseExecutor,
} from "~/libs/packages/database/database";

type Constructor = {
  database: Pick<Database, "transaction">;
  labelRepository: Pick<
    LabelRepository,
    | "addDocuments"
    | "countColors"
    | "countOwned"
    | "create"
    | "delete"
    | "findAllOwned"
    | "findOwned"
    | "findReadableDocuments"
    | "hasFullDocument"
    | "isNameTaken"
    | "lockUser"
    | "removeDocuments"
    | "update"
  >;
};

type LabelDocuments = { id: string; ids: readonly string[]; userId: string };

// The colours a label gets without a choice: every one but gray, which
// looks faded on a white card and stays an explicit choice only.
const AUTOMATIC_LABEL_COLORS = LABEL_COLORS.filter((color) => color !== "gray");

// The least used of the automatic colours, the first of them in LABEL_COLORS
// order on a tie: new labels differ without a choice (ADR-0031, decision 3).
// Gray labels are not counted.
const leastUsedColor = (
  counts: ReadonlyMap<LabelColor, number>,
): LabelColor => {
  let best: LabelColor = "red";

  for (const color of AUTOMATIC_LABEL_COLORS) {
    if ((counts.get(color) ?? 0) < (counts.get(best) ?? 0)) {
      best = color;
    }
  }

  return best;
};

// A user's personal labels and their links to documents (ADR-0031). Knows
// nothing about HTTP: a label of someone else or a document the user cannot
// read rejects with LabelError "not-found" / "document-not-found", a limit,
// a taken name or a document in Trash with the 409 codes. Every write takes
// the user's advisory lock first, so the counts of the limits and the name
// check hold until the write commits. A label is not an edit of a document:
// nothing here touches `documents`.
class LabelService {
  private readonly database: Constructor["database"];

  private readonly labelRepository: Constructor["labelRepository"];

  public constructor({ database, labelRepository }: Constructor) {
    this.database = database;
    this.labelRepository = labelRepository;
  }

  public async list(userId: string): Promise<LabelListResponseDto> {
    const labels = await this.labelRepository.findAllOwned(userId);

    return { items: labels.map((label) => label.toDto()) };
  }

  public async create({
    color,
    name,
    userId,
  }: {
    color?: LabelColor | undefined;
    name: string;
    userId: string;
  }): Promise<LabelDto> {
    return await this.database.transaction(async (executor) => {
      await this.labelRepository.lockUser(userId, executor);

      if (
        (await this.labelRepository.countOwned(userId, executor)) >=
        LabelRule.LABELS_MAX
      ) {
        throw new LabelError(LabelErrorCode.LABEL_LIMIT);
      }

      if (await this.labelRepository.isNameTaken({ name, userId }, executor)) {
        throw new LabelError(LabelErrorCode.LABEL_NAME_TAKEN);
      }

      const label = await this.labelRepository.create(
        {
          color:
            color ??
            leastUsedColor(
              await this.labelRepository.countColors(userId, executor),
            ),
          name,
          userId,
        },
        executor,
      );

      return label.toDto();
    });
  }

  // A rename that changes only the case keeps the same key: no conflict.
  public async update({
    color,
    id,
    name,
    userId,
  }: {
    color?: LabelColor | undefined;
    id: string;
    name?: string | undefined;
    userId: string;
  }): Promise<LabelDto> {
    return await this.database.transaction(async (executor) => {
      // Ownership first: someone else's label is a 404 whatever its name.
      await this.lockOwnedLabel({ id, userId }, executor);

      if (
        name !== undefined &&
        (await this.labelRepository.isNameTaken(
          { exceptId: id, name, userId },
          executor,
        ))
      ) {
        throw new LabelError(LabelErrorCode.LABEL_NAME_TAKEN);
      }

      const updated = await this.labelRepository.update(
        { color, id, name, userId },
        executor,
      );
      const label = updated
        ? await this.labelRepository.findOwned({ id, userId }, executor)
        : null;

      if (label === null) {
        throw new LabelError("not-found");
      }

      return label.toDto();
    });
  }

  public async delete({ id, userId }: { id: string; userId: string }) {
    await this.database.transaction(async (executor) => {
      await this.labelRepository.lockUser(userId, executor);

      if (!(await this.labelRepository.delete({ id, userId }, executor))) {
        throw new LabelError("not-found");
      }
    });
  }

  // All or nothing (ADR-0031, decision 3): every id readable, none in
  // Trash, no document past DOCUMENT_LABELS_MAX; a label already there is
  // left alone.
  public async addDocuments({ id, ids, userId }: LabelDocuments) {
    await this.database.transaction(async (executor) => {
      await this.lockOwnedLabel({ id, userId }, executor);

      const documents = await this.labelRepository.findReadableDocuments(
        { ids, userId },
        executor,
      );

      if (documents.length !== ids.length) {
        throw new LabelError("document-not-found");
      }

      if (documents.some(({ isTrashed }) => isTrashed)) {
        throw new LabelError(LabelErrorCode.DOCUMENT_IN_TRASH);
      }

      if (
        await this.labelRepository.hasFullDocument(
          { documentIds: ids, labelId: id, userId },
          LabelRule.DOCUMENT_LABELS_MAX,
          executor,
        )
      ) {
        throw new LabelError(LabelErrorCode.DOCUMENT_LABEL_LIMIT);
      }

      await this.labelRepository.addDocuments(
        { documentIds: ids, labelId: id, userId },
        executor,
      );
    });
  }

  // All or nothing: every id readable; a document in Trash its owner still
  // reads may lose a label. A label that is not there is no error.
  public async removeDocuments({ id, ids, userId }: LabelDocuments) {
    await this.database.transaction(async (executor) => {
      await this.lockOwnedLabel({ id, userId }, executor);

      const documents = await this.labelRepository.findReadableDocuments(
        { ids, userId },
        executor,
      );

      if (documents.length !== ids.length) {
        throw new LabelError("document-not-found");
      }

      await this.labelRepository.removeDocuments(
        { documentIds: ids, labelId: id, userId },
        executor,
      );
    });
  }

  private async lockOwnedLabel(
    { id, userId }: { id: string; userId: string },
    executor: DatabaseExecutor,
  ): Promise<void> {
    await this.labelRepository.lockUser(userId, executor);

    if (
      (await this.labelRepository.findOwned({ id, userId }, executor)) === null
    ) {
      throw new LabelError("not-found");
    }
  }
}

export { LabelService };
