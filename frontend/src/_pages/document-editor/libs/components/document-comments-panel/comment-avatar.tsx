import { type DocumentCommentDto } from "@shared/index";
import { UserRound } from "lucide-react";
import { type FC } from "react";
import { Avatar, AvatarFallback } from "~/libs/components/ui/ui";
import { UserAvatar } from "~/libs/components/user-avatar/user-avatar";
import { cn, getNameParts } from "~/libs/helpers/helpers";

type Properties = {
  author: DocumentCommentDto["author"];
  // The root comment's avatar is 32 px, a reply's 24 px.
  size: "reply" | "root";
};

// A comment author's avatar (ADR-0024, decision 10): the picture by the id
// and the version the answer carries, else the initials. A deleted account
// (author null) is a neutral person icon. Decorative: the name beside it
// says who wrote the comment.
const CommentAvatar: FC<Properties> = ({ author, size }) => {
  const sizeClassName = size === "root" ? "size-8" : "size-6";

  if (author === null) {
    return (
      <Avatar
        aria-hidden="true"
        data-slot="comment-avatar-placeholder"
        className={cn("after:hidden", sizeClassName)}
      >
        <AvatarFallback>
          <UserRound className="size-1/2" />
        </AvatarFallback>
      </Avatar>
    );
  }

  return (
    <UserAvatar
      userId={author.id}
      avatarVersion={author.avatarVersion}
      initials={getNameParts(author.fullName).initials}
      className={sizeClassName}
      fallbackClassName={size === "root" ? "text-xs" : "text-[10px]"}
    />
  );
};

export { CommentAvatar };
