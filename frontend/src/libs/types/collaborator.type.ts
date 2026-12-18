import { type AvatarTone } from "../enums/enums";
import { type ValueOf } from "./value-of.type";

// The picture of a person's avatar (ADR-0024, decisions 9 and 10): their id
// and avatar version, which the picture's address carries as `?v=`.
type CollaboratorAvatar = {
  userId: string;
  version: number;
};

// A person shown as an avatar next to a document: initials and one of the
// design's three fills, and the picture drawn over them when the person has
// an avatar the user may see (null: initials only, as offline).
// `name`, when given, is the avatar's `title`: the full name for the mouse
// (the table's "Shared with", ticket shared-with-column/01).
type Collaborator = {
  initials: string;
  tone: ValueOf<typeof AvatarTone>;
  avatar: CollaboratorAvatar | null;
  name?: string;
};

export { type Collaborator, type CollaboratorAvatar };
