"use client";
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
// when the dialog closes. Each opening draws a new dialog (its `key`), so it
// starts at the empty drop zone, never at the list of an earlier import.
const ImportDocumentsButton: FC<Properties> = ({
  className,
  place,
  userId,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [openings, setOpenings] = useState(0);
  const button = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="outline"
        className={className}
        onClick={() => {
          setOpenings((count) => count + 1);
          setIsOpen(true);
        }}
      >
        Import…
      </Button>
      <ImportDocumentsDialog
        key={openings}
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
