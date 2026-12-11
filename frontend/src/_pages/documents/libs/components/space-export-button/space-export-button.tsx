"use client";
import { DownloadIcon } from "lucide-react";
import { type FC, useRef, useState } from "react";
import { ExportDocumentsDialog } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

type Properties = {
  space: { id: string; name: string };
  className?: string;
};

// "Export…" in the header of a space's screen, for its owner and for a
// member (ADR-0025, decision 10): opens the export dialog for the documents
// of the space the user reads. Focus goes back to the button when it closes.
const SpaceExportButton: FC<Properties> = ({ space, className }) => {
  const [isOpen, setIsOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="outline"
        className={className}
        onClick={() => {
          setIsOpen(true);
        }}
      >
        <DownloadIcon
          aria-hidden="true"
          className="hidden size-3.5 max-md:block"
        />
        <span className="max-md:sr-only">Export…</span>
      </Button>
      <ExportDocumentsDialog
        isOpen={isOpen}
        onOpenChange={(next) => {
          setIsOpen(next);

          if (!next) {
            requestAnimationFrame(() => button.current?.focus());
          }
        }}
        description={`The documents of ${space.name} you can read, as one .zip. Folders become directories.`}
        request={{ scope: "space", spaceId: space.id }}
      />
    </>
  );
};

export { SpaceExportButton };
