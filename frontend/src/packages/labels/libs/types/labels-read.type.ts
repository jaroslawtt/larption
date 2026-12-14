import { type LabelDto } from "@shared/index";

// The user's labels as a page read them (getLabelsOrEmpty): `error` when
// GET /labels failed, with no labels, so the sidebar's section is empty and
// the page still draws; the Documents screen then passes the URL's label ids
// on as they are instead of dropping the ones it does not know.
type LabelsRead =
  | { status: "success"; labels: LabelDto[] }
  | { status: "error"; labels: [] };

export { type LabelsRead };
