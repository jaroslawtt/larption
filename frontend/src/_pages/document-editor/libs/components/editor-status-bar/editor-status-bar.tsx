import { type FC } from "react";

type Properties = {
  wordCount: number;
  createdLabel: string;
};

// Word count, counted from the document as it is edited, and the creation
// date, as static text. The count is not a live region: announcing it on
// every keystroke would drown out the typing.
const EditorStatusBar: FC<Properties> = ({ wordCount, createdLabel }) => {
  return (
    <footer className="flex h-9 shrink-0 items-center justify-between gap-3 border-t border-muted px-4 md:px-5 text-[11.5px] text-muted-foreground">
      <span className="whitespace-nowrap">{`${wordCount} ${wordCount === 1 ? "word" : "words"}`}</span>
      <span className="min-w-0 truncate whitespace-nowrap">{createdLabel}</span>
    </footer>
  );
};

export { EditorStatusBar };
