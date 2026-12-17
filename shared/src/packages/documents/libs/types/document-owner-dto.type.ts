import { type z } from "zod";
import { type documentOwner } from "../validation-schemas/document-owner.validation-schema";

type DocumentOwnerDto = z.infer<typeof documentOwner>;

export { type DocumentOwnerDto };
