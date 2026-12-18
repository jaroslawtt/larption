import { DocumentAccess, DocumentListScope } from "@shared/index";
import Link from "next/link";
import { type FC } from "react";
import {
  DOCUMENT_ACCESS_ICONS,
  DOCUMENT_ACCESS_LABELS,
  DOCUMENTS_TAB_ACTIONS,
} from "../../constants/constants";
import { getDocumentsPath, hasDocumentRowMenu } from "../../helpers/helpers";
import {
  type DocumentListItem,
  type DocumentsColumn,
  type DocumentsTab,
} from "../../types/types";
import { DocumentRowMenu } from "../document-row-menu/document-row-menu";
import { LabelChips } from "../label-chips/label-chips";
import { SharedBadge } from "../shared-badge/shared-badge";
import { SharedWithAvatars } from "../shared-with-avatars/shared-with-avatars";
import { UnsentChangesBadge } from "../unsent-changes-badge/unsent-changes-badge";
import { CollaboratorAvatars, Icon } from "~/libs/components/components";
import { Checkbox, TableCell, TableRow } from "~/libs/components/ui/ui";
import { AvatarTone } from "~/libs/enums/enums";
import { cn, getNameParts } from "~/libs/helpers/helpers";
import { type Collaborator } from "~/libs/types/types";

const CELL_CLASS = "py-0 pr-0 pl-3.5";
// Below 768 px the table keeps "Name", "Edited" and the actions only.
const PHONE_HIDDEN_CLASS = "max-md:hidden";
const TEXT_CELL_CLASS = cn(CELL_CLASS, "text-[12.5px] text-foreground-600");

type Properties = {
  tab: DocumentsTab;
  document: DocumentListItem;
  // The signed-in user's avatar, for "Owner" on the user's own documents.
  owner: Collaborator;
  // The columns the table shows besides the selection, "Name" and the
  // actions, in its order (Columns, ADR-0012, decision 7).
  columns: readonly DocumentsColumn[];
  isSelected: boolean;
  // Some row of the page is selected: every own row's checkbox shows then,
  // so the next one needs no hover to find.
  isSelectionActive: boolean;
  onSelectedChange: (id: DocumentListItem["id"], isSelected: boolean) => void;
};

// "Owner" says whose the document is (ADR-0013, decision 4; ADR-0015,
// decision 5): on the user's own the user's avatar and "You"; on one shared
// with the user its owner's avatar and full name. The owner's email is not
// drawn: it is in the `title` of the drawn (aria-hidden) avatar and name,
// a hint for the mouse, and in the hidden text a screen reader hears
// ("Ada Lovelace, ada@example.com"), so two owners of one name differ. The
// `title` is not on the cell: a screen reader would read the email twice.
// "Access" says what the user may do (`sharing === null` is the owner): an
// icon and the word in grey text, no colour (ADR-0015, decision 5): "Owner"
// is `muted-foreground`, 4.73:1 on white and 4.53:1 on the selected row's
// `row-selected` at 12.5px (held by access-contrast.test.ts), AA is 4.5. A shared
// document's title is followed by the "Shared" badge, outside the link and
// kept whole while the title is cut, whether "Owner" and "Access" show or
// not; so is "Unsent changes" (ADR-0014, decision 9), after it. Versions is
// the document's own version number: every save raises it by one. "Last
// edited" is the time only: the list does not say who saved last, and with
// sharing anyone with access may have. On Trash the column is "Deleted":
// when the document was moved there, and under it when it will be deleted
// forever; its two lines are why a Trash row is 52px and every other 40px.
// "Created" is when the document was created. A column the table hides has
// no cell. The last cell holds the row's "…" menu with the tab's actions, if
// the tab has any. A document shared with the user has neither the
// selection checkbox nor the "…" menu (ADR-0013, decision 5): a member
// neither archives nor trashes it, and every action of the selection bar
// would be refused. Its cells stay, empty, so the columns line up.
// An own row's checkbox is drawn only on hover, on keyboard focus, when
// checked or on a selected row, while any row is selected (so the next is
// easy to find) and always where the device cannot hover (ADR-0015,
// decision 6; ticket documents-redesign/05); it stays in the accessibility
// tree and the Tab order, only its look hides. "Open" (see the cell) is the
// design's second target to the same document.
const DocumentsTableRow: FC<Properties> = ({
  tab,
  document,
  owner,
  columns,
  isSelected,
  isSelectionActive,
  onSelectedChange,
}) => {
  const titleClass = cn("truncate text-[13.5px]", isSelected && "font-medium");
  const isOwn = document.sharing === null;
  const access =
    document.sharing === null ? DocumentAccess.OWNER : document.sharing.role;

  return (
    <TableRow
      data-state={isSelected ? "selected" : undefined}
      className={cn(
        "group/row border-muted data-[state=selected]:bg-row-selected",
        document.trash === null ? "h-[40px]" : "h-[52px]",
      )}
    >
      <TableCell className={cn(CELL_CLASS, PHONE_HIDDEN_CLASS)}>
        {isOwn && (
          <Checkbox
            aria-label={`Select ${document.title}`}
            checked={isSelected}
            onCheckedChange={(checked) => {
              onSelectedChange(document.id, checked === true);
            }}
            data-selecting={isSelectionActive ? "true" : undefined}
            className="size-[15px] opacity-0 group-hover/row:opacity-100 group-data-[state=selected]/row:opacity-100 focus:opacity-100 focus-visible:opacity-100 data-[selecting=true]:opacity-100 data-[state=checked]:opacity-100 [@media(hover:none)]:opacity-100"
          />
        )}
      </TableCell>
      <TableCell className={CELL_CLASS}>
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon
            name="file"
            strokeWidth={1.8}
            className="size-4 shrink-0 text-foreground-400"
          />
          <Link
            href={document.href}
            className={cn(
              titleClass,
              "min-w-0 rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50",
            )}
          >
            {document.title}
          </Link>
          {document.sharing !== null && <SharedBadge />}
          <UnsentChangesBadge documentId={document.id} />
          {/* A second target to the same document, for the mouse: hidden
              from a screen reader and out of the Tab order, so the title
              stays the row's one link and its name. Shown on hover and
              while the title has keyboard focus; a device that cannot hover
              has no use for it (the title is the link). At `opacity-0` it
              still takes its room (about 40px of "Name"): on purpose, so
              nothing shifts when it appears on hover. */}
          <Link
            href={document.href}
            tabIndex={-1}
            aria-hidden="true"
            className="ml-auto shrink-0 rounded-[5px] border bg-background px-1.5 py-px text-[11px] text-foreground-600 opacity-0 group-hover/row:opacity-100 group-has-[a:focus-visible]/row:opacity-100 [@media(hover:none)]:hidden"
          >
            Open
          </Link>
        </div>
      </TableCell>
      {columns.includes("owner") && (
        <TableCell className={cn(TEXT_CELL_CLASS, PHONE_HIDDEN_CLASS)}>
          {document.sharing === null ? (
            <span className="flex items-center gap-2">
              <CollaboratorAvatars
                collaborators={[owner]}
                isOnSelectedRow={isSelected}
              />
              You
            </span>
          ) : (
            <>
              <span className="sr-only">
                {`${document.sharing.ownerFullName}, ${document.sharing.ownerEmail}`}
              </span>
              <span
                aria-hidden="true"
                title={`${document.sharing.ownerFullName}, ${document.sharing.ownerEmail}`}
                className="flex items-center gap-2"
              >
                <CollaboratorAvatars
                  collaborators={[
                    {
                      avatar: document.sharing.ownerAvatar,
                      initials: getNameParts(document.sharing.ownerFullName)
                        .initials,
                      tone: AvatarTone.MEDIUM,
                    },
                  ]}
                  isOnSelectedRow={isSelected}
                />
                <span className="truncate">
                  {document.sharing.ownerFullName}
                </span>
              </span>
            </>
          )}
        </TableCell>
      )}
      {columns.includes("access") && (
        <TableCell className={cn(CELL_CLASS, PHONE_HIDDEN_CLASS)}>
          <span
            className={cn(
              "flex items-center gap-1.5 text-[12.5px]",
              access === DocumentAccess.OWNER
                ? "text-muted-foreground"
                : "text-foreground-600",
            )}
          >
            <Icon
              name={DOCUMENT_ACCESS_ICONS[access]}
              className="size-3.5 shrink-0 text-foreground-400"
            />
            {DOCUMENT_ACCESS_LABELS[access]}
          </span>
        </TableCell>
      )}
      {columns.includes("space") && (
        <TableCell className={cn(TEXT_CELL_CLASS, PHONE_HIDDEN_CLASS)}>
          {/* A document in no space, or one shared with the user, has an
              empty cell, as a shared row's "…" cell is empty. */}
          {document.space !== null && (
            <Link
              href={getDocumentsPath({
                tab: DocumentListScope.ALL,
                query: {
                  space: document.space.id,
                  ...(document.space.folder === null
                    ? {}
                    : { folder: document.space.folder.id }),
                },
              })}
              className="flex min-w-0 items-center gap-1.5 rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <Icon
                name={document.space.folder === null ? "layers" : "folder"}
                className="size-3.5 shrink-0 text-foreground-400"
              />
              <span className="truncate">
                {document.space.folder === null
                  ? document.space.name
                  : `${document.space.name} / ${document.space.folder.name}`}
              </span>
            </Link>
          )}
        </TableCell>
      )}
      {columns.includes("shared-with") && (
        <TableCell className={cn(CELL_CLASS, PHONE_HIDDEN_CLASS)}>
          {/* Who the user's own document is shared with (ticket
              shared-with-column/01). A row shared with the user has an
              empty cell: a member is not shown who else has the document,
              as the owner's Share dialog is not theirs. So does a row
              whose members are not known (offline). */}
          {isOwn && document.members !== null && (
            <SharedWithAvatars
              members={document.members}
              isInSpace={document.space !== null}
              isOnSelectedRow={isSelected}
            />
          )}
        </TableCell>
      )}
      {columns.includes("labels") && (
        <TableCell className={cn(CELL_CLASS, PHONE_HIDDEN_CLASS)}>
          {/* One line: the chips shrink and cut their names, "+N" stays. */}
          <LabelChips
            labels={document.labels}
            isCompact
            className="overflow-hidden"
          />
        </TableCell>
      )}
      {columns.includes("versions") && (
        <TableCell
          className={cn(TEXT_CELL_CLASS, PHONE_HIDDEN_CLASS, "text-right")}
        >
          {document.version}
        </TableCell>
      )}
      {columns.includes("created") && (
        <TableCell
          className={cn(TEXT_CELL_CLASS, PHONE_HIDDEN_CLASS, "truncate")}
        >
          {document.createdLabel}
        </TableCell>
      )}
      {columns.includes("edited") && (
        <TableCell className={TEXT_CELL_CLASS}>
          {document.trash === null ? (
            document.editedLabel
          ) : (
            <span className="flex flex-col">
              <span className="truncate">{document.trash.deletedLabel}</span>
              <span className="truncate text-[11.5px] text-muted-foreground">
                {document.trash.purgeLabel}
              </span>
            </span>
          )}
        </TableCell>
      )}
      {DOCUMENTS_TAB_ACTIONS[tab].length > 0 && (
        <TableCell className="py-0 pr-3.5 pl-3.5 max-md:px-0 max-md:text-center">
          {/* The design shows it only on selected rows. Here it also shows
              on hover, on keyboard focus, while its menu is open, and
              always on a device that cannot hover (touch), where hover
              would never reveal it. */}
          {hasDocumentRowMenu(tab, document) && (
            <DocumentRowMenu
              tab={tab}
              document={document}
              className="max-md:size-10 opacity-0 group-hover/row:opacity-100 group-data-[state=selected]/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
            />
          )}
        </TableCell>
      )}
    </TableRow>
  );
};

export { DocumentsTableRow };
