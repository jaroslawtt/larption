import { AppRoute } from "~/libs/enums/enums";

// A label's link: "All documents" filtered by it (`/?labels=<id>`), the
// view kept, every other filter, the search and the place left behind, as a
// tab's link does (ADR-0012, decision 5). The order of the keys is
// getDocumentsPath's: `view` before `labels`. The sidebar's items and the
// Labels dialog's document counts link here.
const getLabelPath = (id: string, view: "table" | undefined): string => {
  const search = new URLSearchParams();

  if (view !== undefined) {
    search.set("view", view);
  }

  search.set("labels", id);

  return `${AppRoute.ROOT}?${search.toString()}`;
};

export { getLabelPath };
