import { type LabelColor } from "@shared/index";

// A label as the repository reads it back, with the number of documents it
// counts for its owner.
type LabelObject = {
  color: LabelColor;
  createdAt: Date;
  documentCount: number;
  id: string;
  name: string;
  updatedAt: Date;
  userId: string;
};

export { type LabelObject };
