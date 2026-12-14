import { ApiPath, LabelsApiPath } from "@shared/index";

// The path of a label route with its id put in (`:id`).
const getLabelsApiPath = (
  template: (typeof LabelsApiPath)[keyof typeof LabelsApiPath],
  id = "",
): string => {
  const path = template.replace(":id", id);

  return `${ApiPath.LABELS}${path === "/" ? "" : path}`;
};

export { getLabelsApiPath };
