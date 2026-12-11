"use client";
import { DocumentAccess } from "@shared/index";
import { EyeIcon } from "lucide-react";
import { type FC } from "react";
import { useDocumentSave } from "../document-save-provider/document-save-provider";

// "View only" in the top bar where the save state would be, for a member
// who may read the document but not change it (ADR-0008). Such a page
// saves nothing, so there is no save state to show. The text field itself
// is marked read-only for assistive technology (aria-readonly).
const ViewOnlyBadge: FC = () => {
  const { access } = useDocumentSave();

  if (access !== DocumentAccess.VIEWER) {
    return null;
  }

  return (
    // Below 768 px an eye with the same name (spec mobile-layout, decision 6).
    <span
      title="View only"
      className="inline-flex h-5 shrink-0 items-center rounded-md border px-[7px] text-[11px] text-foreground-600 max-md:h-6 max-md:min-w-6 max-md:justify-center max-md:border-0 max-md:px-0"
    >
      <EyeIcon aria-hidden="true" className="size-4 md:hidden" />
      <span className="max-md:sr-only">View only</span>
    </span>
  );
};

export { ViewOnlyBadge };
