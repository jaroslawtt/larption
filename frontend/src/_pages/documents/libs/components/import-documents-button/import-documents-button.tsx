"use client";
import { UploadIcon } from "lucide-react";
import { type FC, useRef, useState } from "react";
import { ImportDocumentsDialog } from "../import-documents-dialog/import-documents-dialog";
import { Button } from "~/libs/components/ui/ui";

type Properties = {
  className?: string;
  // The own space or folder on screen, or null on "All documents".
  place: null | { folderId: string | null; name: string; spaceId: string };
  userId: string;
};

// "Import…" in the header of "All documents" and of the screen of the user's
// own space or folder (ADR-0025, decision 11). Focus goes back to the button
// when the dialog closes.
const ImportDocumentsButton: FC<Properties> = ({
  className,
  place,
  userId,
}) => {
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
        <UploadIcon
          aria-hidden="true"
          className="hidden size-3.5 max-md:block"
        />
        <span className="max-md:sr-only">Import…</span>
      </Button>
      <ImportDocumentsDialog
        isOpen={isOpen}
        onOpenChange={(next) => {
          setIsOpen(next);

          if (!next) {
            requestAnimationFrame(() => button.current?.focus());
          }
        }}
        target={
          place === null
            ? null
            : {
                folderId: place.folderId,
                name: place.name,
                spaceId: place.spaceId,
              }
        }
        userId={userId}
      />
    </>
  );
};

export { ImportDocumentsButton };
