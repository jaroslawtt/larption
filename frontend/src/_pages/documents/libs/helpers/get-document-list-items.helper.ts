import { DocumentAccess, type DocumentSummaryDto } from "@shared/index";
import { type DocumentEditedGroup } from "../constants/constants";
import {
  type DocumentListItem,
  type DocumentListItemSharing,
  type DocumentListItemTrash,
} from "../types/types";
import {
  capitalize,
  getCalendarDayDifference,
  getDocumentPath,
  getRelativeTimeLabel,
  getTrashPurgeDays,
} from "~/libs/helpers/helpers";

// The last UTC calendar day, counting back from today, that is still in the
// group "Previous 7 days": today is day 0, so the window is the seven days
// of the filter "Edited · Last 7 days". From the next day back a tile's time
// is a date.
const PREVIOUS_DAYS_MAX = 6;

const RELATIVE_DAYS = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

// When the purge deletes a document in Trash, in the days
// getTrashPurgeDays counts — the day the editor's banner names: "in 30
// days" just after the move, then "tomorrow" and "today" on that date,
// also once the deadline has passed and the hourly purge has not yet run.
const getPurgeLabel = (trashedAt: string, now: Date): string => {
  return `Deleted forever ${RELATIVE_DAYS.format(getTrashPurgeDays(trashedAt, now), "day")}`;
};

const getTrashLabels = (
  trashedAt: string | null,
  now: Date,
): DocumentListItemTrash => {
  if (trashedAt === null) {
    return null;
  }

  return {
    deletedLabel: `Deleted ${getRelativeTimeLabel(trashedAt, now)}`,
    purgeLabel: getPurgeLabel(trashedAt, now),
  };
};

// Who shared the document with the user and their role in it, from the
// row's `owner` and `access` (ADR-0013, decision 2); none for the user's
// own document. The owner's picture needs both their id and avatar version
// (ADR-0024, decision 10): a backend from before them gives initials.
const getSharing = ({
  owner,
  access,
}: DocumentSummaryDto): DocumentListItemSharing => {
  if (access === DocumentAccess.OWNER) {
    return null;
  }

  return {
    ownerAvatar:
      owner.avatarVersion === null
        ? null
        : { userId: owner.id, version: owner.avatarVersion },
    ownerEmail: owner.email,
    ownerFullName: owner.fullName,
    role: access,
  };
};

// The card view's group of an edit: the UTC calendar days from it to `now`,
// the days the tile's time counts ("yesterday" … "6 days ago" are Previous 7
// days, a date is Earlier). A moment ahead of `now` is today.
const getEditedGroup = (updatedAt: string, now: Date): DocumentEditedGroup => {
  const days = getCalendarDayDifference(new Date(updatedAt), now);

  if (days <= 0) {
    return "today";
  }

  return days <= PREVIOUS_DAYS_MAX ? "previous" : "earlier";
};

const toDocumentListItem = (
  document: DocumentSummaryDto,
  now: Date,
): DocumentListItem => {
  const {
    id,
    title,
    excerpt,
    snippet,
    version,
    createdAt,
    updatedAt,
    trashedAt,
  } = document;

  return {
    id,
    title,
    excerpt,
    snippet,
    version,
    href: getDocumentPath(id),
    editedLabel: capitalize(getRelativeTimeLabel(updatedAt, now)),
    editedGroup: getEditedGroup(updatedAt, now),
    createdLabel: capitalize(getRelativeTimeLabel(createdAt, now)),
    sharing: getSharing(document),
    trash: getTrashLabels(trashedAt, now),
    space: document.space,
    labels: document.labels,
    members: document.members,
  };
};

// The API's list items as the lists draw them, with labels from the moment
// the page is drawn, in UTC as every list label ("Last edited", the table's
// "Created"). A document shared with the user keeps who shared it and the
// user's role; a document in Trash (`scope=trashed`) also gets when it was
// deleted and when it will be deleted forever.
const getDocumentListItems = (
  documents: readonly DocumentSummaryDto[],
  now: Date,
): DocumentListItem[] => {
  return documents.map((document) => toDocumentListItem(document, now));
};

export { getDocumentListItems };
