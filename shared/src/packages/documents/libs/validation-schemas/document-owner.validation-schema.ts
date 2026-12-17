import { z } from "zod";
import { avatarVersion } from "../../../account/libs/validation-schemas/account-avatar.validation-schema";

// Whose a document is, as a list row and GET /documents/:id carry it
// (ADR-0013, decision 2): `fullName` gives the avatar's initials. The
// owner's id and avatar version (ADR-0024, decision 10): the picture's
// address is the id's, with `?v=<avatarVersion>`; a null version draws
// initials. Both required since ticket account/09, the second step of
// decision 10 (the backend and the frontend together).
const documentOwner = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string(),
  avatarVersion,
});

export { documentOwner };
