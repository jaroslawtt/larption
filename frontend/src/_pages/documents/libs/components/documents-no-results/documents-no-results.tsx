import Link from "next/link";
import { type FC } from "react";
import { Icon } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

const HEADING_ID = "documents-no-results-heading";

type Properties = {
  // The same list without its filters and search: "Clear filters".
  clearPath: string;
};

// In place of the lists when the filters or the search match nothing in a
// tab that has documents (ADR-0012, decision 8). Unlike the tab's empty
// state it offers no "New document": the list is not empty, only narrowed.
const DocumentsNoResults: FC<Properties> = ({ clearPath }) => {
  return (
    <section
      aria-labelledby={HEADING_ID}
      className="flex flex-col items-center rounded-lg border border-dashed px-6 py-16 text-center max-md:px-4 max-md:py-12"
    >
      <Icon
        name="filter"
        strokeWidth={1.8}
        className="size-6 text-foreground-400"
      />
      <h2 id={HEADING_ID} className="pt-3 text-[15px] font-medium">
        No documents match your filters
      </h2>
      <p className="max-w-[320px] pt-1.5 break-words text-[13px] text-muted-foreground">
        Try another period, other text or other labels, or clear the filters to
        see the whole list.
      </p>
      <Button
        asChild
        variant="outline"
        className="mt-5 h-9 px-4 text-[13.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground-600"
      >
        <Link href={clearPath}>Clear filters</Link>
      </Button>
    </section>
  );
};

export { DocumentsNoResults };
