import { type FC } from "react";
import { cn } from "~/libs/helpers/helpers";

type Properties = {
  // The last node of the tree: the vertical line stops at its elbow.
  isLast: boolean;
  // The elbow's height from the node's top: the middle of its avatar or of
  // the "Show more" button.
  elbow: "button" | "reply";
};

// The connector of a thread's tree: a vertical line down the node's left
// edge and a short horizontal elbow to its avatar. Purely decorative, so
// hidden from assistive technology; the replies stay a list.
const CommentTreeBranch: FC<Properties> = ({ isLast, elbow }) => {
  const isReply = elbow === "reply";

  return (
    <>
      <span
        aria-hidden="true"
        data-slot="comment-tree-line"
        className={cn(
          "absolute top-0 left-0 w-px bg-foreground-400",
          isLast ? (isReply ? "h-3" : "h-3.5") : "bottom-0",
        )}
      />
      <span
        aria-hidden="true"
        data-slot="comment-tree-elbow"
        className={cn(
          "absolute left-0 h-px w-(--elbow) bg-foreground-400",
          isReply ? "top-3" : "top-3.5",
        )}
      />
    </>
  );
};

export { CommentTreeBranch };
