// Client components import this barrel (the sidebar's Labels section and
// its dialog), so it holds only server actions, which reach the browser as
// references, constants and types. The read that touches cookies lives
// behind its own barrel, `api/api.ts`.
export {
  labelCreateAction,
  labelDeleteAction,
  labelDocumentsAddAction,
  labelDocumentsRemoveAction,
  labelUpdateAction,
} from "./libs/actions/actions";
export { LABEL_COLOR_STYLES } from "./libs/constants/constants";
export {
  type LabelsActionResult,
  type LabelsFailure,
  type LabelsRead,
} from "./libs/types/types";
