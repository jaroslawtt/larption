import Link from "next/link";
import { type FC } from "react";
import { getDocumentsPath } from "../../helpers/helpers";
import {
  type DocumentsQuery,
  type DocumentsTab,
  type DocumentsView,
} from "../../types/types";
import { Icon } from "~/libs/components/components";
import { Button, ButtonGroup } from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

const VIEW_LINKS = [
  { view: "cards", label: "Card view", icon: "grid" },
  { view: "table", label: "Table view", icon: "list" },
] as const satisfies readonly {
  view: DocumentsView;
  label: string;
  icon: string;
}[];

type Properties = {
  tab: DocumentsTab;
  activeView: DocumentsView;
  query: DocumentsQuery;
};

// Links rather than state, so the chosen view survives a reload and can be
// shared: `/?view=table`, `/?tab=archived&view=table`. Both keep the filters,
// order and search, from the first page. The active one is marked with
// aria-current, as in the design.
const DocumentsViewSwitch: FC<Properties> = ({ tab, activeView, query }) => {
  return (
    <ButtonGroup aria-label="View">
      {VIEW_LINKS.map(({ view, label, icon }) => {
        const isActive = view === activeView;

        return (
          <Button
            key={view}
            asChild
            variant="outline"
            size="icon"
            className={cn(
              "size-[34px] max-md:size-10",
              isActive
                ? "bg-muted text-foreground-700"
                : "text-muted-foreground",
            )}
          >
            <Link
              href={getDocumentsPath({ tab, view, query })}
              aria-label={label}
              aria-current={isActive ? "true" : undefined}
            >
              <Icon name={icon} className="size-[15px]" />
            </Link>
          </Button>
        );
      })}
    </ButtonGroup>
  );
};

export { DocumentsViewSwitch };
