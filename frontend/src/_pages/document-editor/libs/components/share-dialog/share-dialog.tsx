"use client";
import {
  DocumentAccess,
  DocumentRole,
  type DocumentRoleValue,
  type ShareLinkResponseDto,
} from "@shared/index";
import { Share2Icon } from "lucide-react";
import {
  type FC,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  SHARE_DIALOG_TEXT,
  SHARE_ROLE_OPTIONS,
} from "../../constants/constants";
import { type RunOneChange, useOneChangeAtATime } from "../../hooks/hooks";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import {
  DEFAULT_SHARE_DIALOG_SHAPE,
  getShareDialogShape,
  ShareDialogSkeleton,
  type ShareDialogShape,
} from "./share-dialog-skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "~/libs/components/ui/ui";
import { getSharePath } from "~/libs/helpers/helpers";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import {
  documentMemberDeleteAction,
  documentMemberUpdateAction,
  documentSharingGetAction,
  type DocumentSharing,
  type DocumentSharingMember,
  shareLinkDeleteAction,
  shareLinkRegenerateAction,
  shareLinkUpdateAction,
} from "~/packages/documents/documents";

// Below 768 px Share is an icon (its name "Share" stays, read from the
// `sr-only` text) with a 40×40 touch area.
const TOP_BAR_BUTTON_CLASS =
  "h-[30px] px-3 text-[12.5px] text-foreground-700 max-md:size-10 max-md:px-0";
// aria-disabled rather than disabled: a disabled control drops keyboard
// focus, and focus would fall out of the dialog.
const INERT_CLASS = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
const SMALL_BUTTON_CLASS = `h-[30px] px-2.5 text-[12.5px] text-foreground-700 ${INERT_CLASS}`;
const ROLE_TRIGGER_CLASS = `h-[30px] w-[108px] text-[12.5px] ${INERT_CLASS}`;

// While loading, and after a failed load, `shape` is what the skeleton draws
// (the last load's, or the common case before any).
type Sharing =
  | { status: "error"; message: string; shape: ShareDialogShape }
  | { status: "loading"; shape: ShareDialogShape }
  | { status: "ready"; sharing: DocumentSharing };

type UpdateSharing = (
  update: (sharing: DocumentSharing) => DocumentSharing,
) => void;

// What the skeleton draws on the next load: the shape of the sharing state
// on screen, or the one the skeleton already draws.
const getShape = (sharing: Sharing): ShareDialogShape => {
  return sharing.status === "ready"
    ? getShareDialogShape(sharing.sharing)
    : sharing.shape;
};

const isDocumentRole = (value: string): value is DocumentRoleValue => {
  return SHARE_ROLE_OPTIONS.some((option) => option.value === value);
};

type RoleSelectProperties = {
  value: DocumentRoleValue;
  label: string;
  isInert: boolean;
  onChange: (role: DocumentRoleValue) => void;
};

// "Can view" / "Can edit": the link's role or a member's, named for a
// screen reader by `label`. While a change is in flight it does not open.
const RoleSelect: FC<RoleSelectProperties> = ({
  value,
  label,
  isInert,
  onChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Select
      value={value}
      open={isOpen}
      onOpenChange={(next) => {
        setIsOpen(next && !isInert);
      }}
      onValueChange={(next) => {
        if (!isInert && isDocumentRole(next) && next !== value) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger
        aria-label={label}
        aria-disabled={isInert}
        className={ROLE_TRIGGER_CLASS}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SHARE_ROLE_OPTIONS.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="text-[12.5px]"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

type PanelProperties = {
  documentId: string;
  sharing: DocumentSharing;
  updateSharing: UpdateSharing;
  // A change is in flight: nothing else that changes the sharing starts.
  isSaving: boolean;
  run: RunOneChange;
  announce: (text: string) => void;
  // Set by every load: the switch takes focus once the loaded panel is up.
  focusOnMountRef: RefObject<boolean>;
};

// The loaded dialog: the link and the members, and every change to them.
//
// One change at a time: while one is in flight, every control that changes
// the sharing is inert (aria-disabled; its handler does nothing), and the
// notice line says "Saving…". The dialog shows only what the backend
// answered — nothing changes before the answer, so nothing has to be put
// back after a refusal.
const SharingPanel: FC<PanelProperties> = ({
  documentId,
  sharing,
  updateSharing,
  isSaving,
  run,
  announce,
  focusOnMountRef,
}) => {
  const [isResetOpen, setIsResetOpen] = useState(false);
  const [isTurnOffOpen, setIsTurnOffOpen] = useState(false);
  const linkSwitch = useRef<HTMLButtonElement>(null);
  const membersHeading = useRef<HTMLHeadingElement>(null);
  const ids = {
    linkSwitch: useId(),
    linkDescription: useId(),
    linkField: useId(),
    membersHeading: useId(),
  };
  const { link, members } = sharing;
  const shareUrl =
    link === null ? "" : `${window.location.origin}${getSharePath(link.token)}`;

  // Once the loaded panel is up — on opening, and after Try again — focus
  // goes to its first control.
  useEffect(() => {
    if (focusOnMountRef.current) {
      focusOnMountRef.current = false;
      linkSwitch.current?.focus();
    }
  }, [focusOnMountRef]);

  const setLink = (next: null | ShareLinkResponseDto): void => {
    updateSharing((current) => ({ ...current, link: next }));
  };

  const setMember = (next: DocumentSharingMember): void => {
    updateSharing((current) => ({
      ...current,
      members: current.members.map((member) =>
        member.userId === next.userId ? next : member,
      ),
    }));
  };

  const onLinkToggle = (isOn: boolean): void => {
    if (isSaving) {
      return;
    }

    if (!isOn) {
      // Turning the link off asks first: the link stops working.
      setIsTurnOffOpen(true);

      return;
    }

    // A new link lets people read; the owner raises it to Can edit.
    run({
      request: () => {
        return shareLinkUpdateAction(documentId, {
          role: DocumentRole.VIEWER,
        });
      },
      onSuccess: setLink,
    });
  };

  const onLinkTurnOff = (): void => {
    run({
      request: () => {
        return shareLinkDeleteAction(documentId);
      },
      onSuccess: () => {
        setLink(null);
      },
      notice: "Link turned off",
    });
  };

  const onLinkRoleChange = (role: DocumentRoleValue): void => {
    run({
      request: () => {
        return shareLinkUpdateAction(documentId, { role });
      },
      onSuccess: setLink,
    });
  };

  const onLinkReset = (): void => {
    run({
      request: () => {
        return shareLinkRegenerateAction(documentId);
      },
      onSuccess: setLink,
      notice: "Link reset. The old link no longer works.",
    });
  };

  // Inert while a change is in flight too: during Reset or turning the link
  // off, the link on screen is about to stop working.
  const onCopy = async (): Promise<void> => {
    if (isSaving) {
      return;
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      announce("Copied");
    } catch {
      announce("Couldn't copy. Select the link and copy it.");
    }
  };

  const onMemberRoleChange = (
    member: DocumentSharingMember,
    role: DocumentRoleValue,
  ): void => {
    run({
      request: () => {
        return documentMemberUpdateAction(documentId, member.userId, {
          role,
        });
      },
      onSuccess: setMember,
    });
  };

  const onMemberRemove = (
    member: DocumentSharingMember,
    button: HTMLElement,
  ): void => {
    if (isSaving) {
      return;
    }

    run({
      request: () => {
        return documentMemberDeleteAction(documentId, member.userId);
      },
      onSuccess: () => {
        const active = window.document.activeElement;

        // The member's row goes, and with it the Remove button. If focus
        // was on it (or already fell to the page), it moves to the list's
        // heading instead of falling out of the dialog; focus the user
        // moved elsewhere in the meantime stays where it is.
        if (
          active === null ||
          active === button ||
          active === window.document.body
        ) {
          membersHeading.current?.focus();
        }

        updateSharing((current) => ({
          ...current,
          members: current.members.filter(
            ({ userId }) => userId !== member.userId,
          ),
        }));
      },
      notice: `Removed ${member.email}`,
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-5 text-[13px]">
      <section
        data-share-section="link"
        className="flex flex-col gap-3"
        aria-label="Link"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor={ids.linkSwitch} className="text-[13px]">
              Anyone with the link
            </Label>
            <p
              id={ids.linkDescription}
              className="text-[12.5px] text-muted-foreground"
            >
              {link === null
                ? SHARE_DIALOG_TEXT.linkOff
                : SHARE_DIALOG_TEXT.linkOn}
            </p>
          </div>
          <Switch
            ref={linkSwitch}
            id={ids.linkSwitch}
            checked={link !== null}
            aria-describedby={ids.linkDescription}
            aria-disabled={isSaving}
            className={INERT_CLASS}
            onCheckedChange={onLinkToggle}
          />
          <AlertDialog open={isTurnOffOpen} onOpenChange={setIsTurnOffOpen}>
            <AlertDialogContent
              onCloseAutoFocus={(event) => {
                // There is no trigger to return to: focus goes back to the
                // switch, turned off or not.
                event.preventDefault();
                linkSwitch.current?.focus();
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>Turn off the link?</AlertDialogTitle>
                <AlertDialogDescription>
                  People who haven&rsquo;t opened it yet won&rsquo;t be able to
                  join. Turning it on again creates a new link. People who
                  already joined keep access.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={onLinkTurnOff}
                >
                  Turn off
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        {link !== null && (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12.5px] text-foreground-600">
                People with the link
              </span>
              <RoleSelect
                value={link.role}
                label="People with the link"
                isInert={isSaving}
                onChange={onLinkRoleChange}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.linkField} className="text-[12.5px]">
                Share link
              </Label>
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  id={ids.linkField}
                  readOnly
                  value={shareUrl}
                  spellCheck={false}
                  className="h-[30px] font-mono text-[12px]"
                  onFocus={(event) => {
                    event.currentTarget.select();
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  aria-disabled={isSaving}
                  className={SMALL_BUTTON_CLASS}
                  onClick={() => {
                    void onCopy();
                  }}
                >
                  Copy link
                </Button>
              </div>
            </div>
            <div className="flex justify-end">
              <AlertDialog
                open={isResetOpen}
                onOpenChange={(next) => {
                  setIsResetOpen(next && !isSaving);
                }}
              >
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-disabled={isSaving}
                    className={SMALL_BUTTON_CLASS}
                  >
                    Reset link
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Reset the share link?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Anyone with the old link won&rsquo;t be able to join.
                      People who already joined keep access.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={onLinkReset}
                    >
                      Reset link
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </>
        )}
      </section>

      <section
        data-share-section="members"
        className="flex flex-col gap-2 border-t pt-4"
        aria-labelledby={ids.membersHeading}
      >
        <h3
          id={ids.membersHeading}
          ref={membersHeading}
          tabIndex={-1}
          className="rounded-sm text-[12.5px] font-medium text-foreground-700 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          People with access
        </h3>
        {members.length === 0 ? (
          <p className="text-[12.5px] text-muted-foreground">
            Only you have access
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {members.map((member) => (
              <li key={member.userId} className="flex min-w-0 flex-col gap-0.5">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 truncate" title={member.email}>
                    {member.email}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <RoleSelect
                      value={member.role}
                      label={`Role of ${member.email}`}
                      isInert={isSaving}
                      onChange={(role) => {
                        onMemberRoleChange(member, role);
                      }}
                    />
                    {member.directRole !== null && (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Remove ${member.email}`}
                        aria-disabled={isSaving}
                        className={SMALL_BUTTON_CLASS}
                        onClick={(event) => {
                          onMemberRemove(member, event.currentTarget);
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
                {member.space !== null && (
                  <p className="text-[12px] wrap-break-word text-muted-foreground">
                    <span className="font-medium text-foreground-600">
                      Via {member.space.name}
                    </span>
                    {member.directRole === null
                      ? SHARE_DIALOG_TEXT.spaceOnly
                      : SHARE_DIALOG_TEXT.spaceAndDirect}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};

type LoadStateProperties = {
  sharing: Exclude<Sharing, { status: "ready" }>;
  onRetry: () => void;
};

// The dialog before the sharing state is in. Loading: the skeleton of the
// loaded dialog, and a status line for a screen reader. Failed: the error
// and Try again over the same skeleton, unseen, so the dialog keeps its size.
const LoadState: FC<LoadStateProperties> = ({ sharing, onRetry }) => {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
      <ShareDialogSkeleton
        shape={sharing.shape}
        isHidden={sharing.status === "error"}
      />
      {sharing.status === "loading" ? (
        <p role="status" className="sr-only">
          Loading sharing settings…
        </p>
      ) : (
        <div className="col-start-1 row-start-1 flex flex-col items-start gap-3">
          <p role="alert" className="text-[13px] text-destructive">
            {`Couldn't load sharing settings. ${sharing.message}`}
          </p>
          <Button
            type="button"
            variant="outline"
            className={SMALL_BUTTON_CLASS}
            onClick={onRetry}
          >
            Try again
          </Button>
        </div>
      )}
    </div>
  );
};

type ShareDialogRootProperties = {
  documentId: string;
};

// The dialog's state lives here, outside the content Radix unmounts on
// close: a change still in flight when the dialog closes keeps its
// "Saving…", its answer lands in the sharing state, and a refusal that came
// back while the dialog was closed shows on the next opening.
const ShareDialogRoot: FC<ShareDialogRootProperties> = ({ documentId }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [sharing, setSharing] = useState<Sharing>({
    status: "loading",
    shape: DEFAULT_SHARE_DIALOG_SHAPE,
  });
  const { isSaving, error, notice, run, announce, clearError, inFlight } =
    useOneChangeAtATime();
  // Each load counts up; an answer to an earlier load is dropped (the dialog
  // was closed and opened again while it was on its way).
  const loadCount = useRef(0);
  const focusOnMountRef = useRef(false);
  const content = useRef<HTMLDivElement>(null);

  const updateSharing: UpdateSharing = (update) => {
    setSharing((current) =>
      current.status === "ready"
        ? { ...current, sharing: update(current.sharing) }
        : current,
    );
  };

  const load = (): void => {
    loadCount.current += 1;

    const current = loadCount.current;
    const start = async (): Promise<void> => {
      if (current !== loadCount.current) {
        return;
      }

      focusOnMountRef.current = true;
      setSharing((previous) => ({
        status: "loading",
        shape: getShape(previous),
      }));

      try {
        const result = await documentSharingGetAction(documentId);

        if (current === loadCount.current) {
          setSharing((previous) =>
            result.status === "success"
              ? { status: "ready", sharing: result.data }
              : {
                  status: "error",
                  message: result.message,
                  shape: getShape(previous),
                },
          );
        }
      } catch {
        if (current === loadCount.current) {
          setSharing((previous) => ({
            status: "error",
            message: GENERIC_ERROR_MESSAGE,
            shape: getShape(previous),
          }));
        }
      }
    };

    // A change still in flight (the dialog was closed and opened again
    // before its answer): the dialog keeps showing it with "Saving…", and
    // loads once it is back, so the load sees the change.
    if (inFlight.current === null) {
      void start();
    } else {
      void inFlight.current.then(start);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        setIsOpen(next);

        if (next) {
          load();
        } else if (inFlight.current === null) {
          // The user has seen the refusal; one that comes back after the
          // dialog closed waits for the next opening.
          clearError();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          // The Publish to web popover hands focus here when its globe goes
          // away (publishing was turned off while it was open).
          data-share-trigger=""
          className={TOP_BAR_BUTTON_CLASS}
        >
          <Share2Icon aria-hidden="true" className="size-4 md:hidden" />
          <span className="max-md:sr-only">Share</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        ref={content}
        className="max-h-[calc(100svh-2rem)] grid-cols-[minmax(0,1fr)] gap-5 overflow-x-hidden overflow-y-auto overscroll-contain sm:max-w-[440px]"
        onOpenAutoFocus={(event) => {
          // Nothing to focus until the sharing state is in: the dialog
          // itself takes focus, and the switch once the panel is up.
          event.preventDefault();
          content.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-[15px]">Share document</DialogTitle>
          <DialogDescription className="text-[12.5px]">
            Share a link to this document and choose what people can do.
          </DialogDescription>
        </DialogHeader>
        <div
          role="alert"
          className="text-[12.5px] wrap-break-word text-destructive empty:hidden"
        >
          {error !== null && <span key={error.id}>{error.text}</span>}
        </div>
        {sharing.status === "ready" ? (
          <SharingPanel
            documentId={documentId}
            sharing={sharing.sharing}
            updateSharing={updateSharing}
            isSaving={isSaving}
            run={run}
            announce={announce}
            focusOnMountRef={focusOnMountRef}
          />
        ) : (
          <LoadState sharing={sharing} onRetry={load} />
        )}
        <p
          aria-live="polite"
          className="min-h-[1lh] text-[12.5px] wrap-break-word text-foreground-600"
        >
          {notice !== null && <span key={notice.id}>{notice.text}</span>}
        </p>
      </DialogContent>
    </Dialog>
  );
};

// Share in the editor's top bar and the dialog it opens (ADR-0008), for the
// document's owner only: a member sees neither. A new document gets it once
// its first edit has created it — before that there is nothing to share.
//
// The dialog loads the link and the members each time it opens, and every
// change goes to the backend through the sharing server actions, one at a
// time. The link shown is absolute, this page's origin and /share/<token>,
// since it is meant to be sent to someone. Radix Dialog keeps focus inside
// while it is open and returns it to Share when it closes; Reset and
// turning the link off ask first in an AlertDialog.
//
// The dialog's single grid column is as wide as the dialog
// (minmax(0, 1fr)): a grid item's minimum width is its content's, so a long
// member email would otherwise widen the column past the dialog and push
// the controls out on the right. The email truncates, with the whole
// address in its title. The role list and the AlertDialogs share the
// dialog's z-index and portal into body after it, so they sit above it.
const ShareDialog: FC = () => {
  const { access, document } = useDocumentSave();

  if (access !== DocumentAccess.OWNER || document === null) {
    return null;
  }

  return <ShareDialogRoot documentId={document.id} />;
};

export { ShareDialog };
