import { LabelController } from "./label.controller";
import { LabelRepository } from "./label.repository";
import { LabelService } from "./label.service";
import { database } from "~/libs/packages/database/database";
import { sessionPlugin } from "~/packages/auth/auth";

const labelService = new LabelService({
  database,
  labelRepository: new LabelRepository(database.client),
});
const labelController = new LabelController({ labelService, sessionPlugin });

export { labelController };
