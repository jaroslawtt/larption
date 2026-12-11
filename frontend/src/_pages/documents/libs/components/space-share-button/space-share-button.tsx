"use client";
import { UserPlusIcon } from "lucide-react";
import { type FC, useRef, useState } from "react";
import { SpaceShareDialog } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

type Properties = {
  space: { id: string; name: string };
  className?: string;
};

// "Share" in the header of a space's screen, for the space's owner only
// (ADR-0020, decision 4): opens the Share space dialog, which is mounted for
// the time it is open, so every opening reads the sharing again. Focus goes
// back to the button when it closes.
const SpaceShareButton: FC<Properties> = ({ space, className }) => {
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
        <UserPlusIcon
          aria-hidden="true"
          className="hidden size-3.5 max-md:block"
        />
        <span className="max-md:sr-only">Share</span>
      </Button>
      {isOpen && (
        <SpaceShareDialog
          space={space}
          onClose={() => {
            setIsOpen(false);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        />
      )}
    </>
  );
};

export { SpaceShareButton };
