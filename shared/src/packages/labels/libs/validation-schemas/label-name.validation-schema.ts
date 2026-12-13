import { z } from "zod";
import { hasControlCharacter } from "../../../users/users";
import { LabelRule } from "../constants/constants";

// The name of a label (ADR-0031, decision 2), as a list's text filter: no
// control character anywhere in what was sent (looked for before trim drops
// a tab at an end), well-formed UTF-16, then 1 to NAME_MAX_CODE_POINTS code
// points once trimmed, so an emoji counts once. Uniqueness, case aside, is
// the server's: it needs the user's set.
const labelName = z
  .string()
  .refine((name) => !hasControlCharacter(name) && name.isWellFormed())
  .trim()
  .refine((name) => {
    const length = Array.from(name).length;

    return length >= 1 && length <= LabelRule.NAME_MAX_CODE_POINTS;
  }, "Name must contain 1–40 Unicode characters without control characters");

export { labelName };
