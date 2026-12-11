"use client";
import { DocumentAccess, type DocumentPublicationDto } from "@shared/index";
import {
  type FC,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getShareBesideGlobe,
  handFocusToMoreOptions,
  isPhoneWidth,
  MORE_OPTIONS_SELECTOR,
  readDocumentPublication,
} from "../../helpers/helpers";
import { type RunOneChange, useOneChangeAtATime } from "../../hooks/hooks";
import { useDocumentSave } from "../document-save-provider/document-save-provider";
import { useDocumentPublication } from "./document-publication-provider";
import { PublishToWebSection } from "./publish-to-web-section";
import { Icon } from "~/libs/components/components";
import {
  Button,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "~/libs/components/ui/ui";
import { cn } from "~/libs/helpers/helpers";

// aria-disabled rather than disabled: a disabled control drops keyboard
// focus, and focus would fall out of the popover.
const RETRY_BUTTON_CLASS =
  "h-[30px] self-start px-2.5 text-[12.5px] text-foreground-700 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

// The button's name, and the tooltip's description of it: a screen reader
// hears the name once and the description after it (the tooltip's
// aria-label is what Radix puts in its role="tooltip" node, which describes
// the trigger), while the visible tooltip shows both.
const GLOBE_TEXT = {
  off: {
    label: "Publish to web",
    description: "Make a public, read-only page",
  },
  on: {
    label: "Published to the web",
    description: "Anyone with the link can read it",
  },
} as const;

// Which read of the popover is out: one started by opening it, or by Try
// again after a failure.
type ReadSource = "open" | "retry";

type PopoverProperties = {
  documentId: string;
};

// The globe and its popover. The one change at a time lives here, outside
// the content Radix unmounts on close: a change still in flight when the
// popover closes keeps its "Saving…", its answer lands in the page's
// publication, and a refusal that came back while it was closed shows on
// the next opening.
const PublishToWebPopover: FC<PopoverProperties> = ({ documentId }) => {
  // The open state is the page's, not the globe's: below 768 px the globe is
  // hidden and "More options" opens the popover through the provider.
  const { state, setState, isOpen, setOpen } = useDocumentPublication();
  // Below 768 px the popover stands under "More options", its own trigger
  // being `display: none`: the anchor reads that button when Radix asks.
  const moreOptions = useMemo(
    () => ({
      get current(): HTMLElement | null {
        return document.querySelector<HTMLElement>(MORE_OPTIONS_SELECTOR);
      },
    }),
    [],
  );
  const [readSource, setReadSource] = useState<null | ReadSource>(null);
  // Counts the failed reads: each "Couldn't check…" is a new node in its
  // alert, so a second failure is read out again.
  const [failureCount, setFailureCount] = useState(0);
  const { isSaving, error, notice, run, announce, clearError, inFlight } =
    useOneChangeAtATime();
  // Counts up with every change and every read: a read's answer is dropped
  // once anything started after it, so it never undoes a change's answer.
  const sequence = useRef(0);
  const latestRead = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Share, when the popover closes after publishing was found off: the
  // globe goes away with it.
  const focusAfterClose = useRef<HTMLElement | null>(null);
  const publication = state.status === "ready" ? state.publication : null;
  const isPublished = publication !== null;
  const text = isPublished ? GLOBE_TEXT.on : GLOBE_TEXT.off;

  const isOffWhileOpen = state.status === "off" && isOpen;

  // A 404 while the popover is open replaces its switch, which had focus,
  // with "Web publishing is turned off.": focus that fell to the body goes
  // to the popover itself, so it stays inside until the user moves it.
  useEffect(() => {
    const active = document.activeElement;

    if (
      isOffWhileOpen &&
      (active === null || active === document.body || !active.isConnected)
    ) {
      content.current?.focus();
    }
  }, [isOffWhileOpen]);

  const runChange: RunOneChange = (operation) => {
    if (inFlight.current === null) {
      sequence.current += 1;
    }

    run(operation);
  };

  const onChange = (next: DocumentPublicationDto | null): void => {
    setState({ status: "ready", publication: next });
  };

  // Reads the publication again: on every opening (the document may have
  // changed since the last read, and "Update published version" depends on
  // it) and on Try again — but not while a change is out, whose answer will
  // be the state. A 404 means publishing is off: the popover says so and the
  // globe goes once it closes. Any other failure keeps a known publication
  // and otherwise leaves the state failed, with Try again.
  const refresh = async (source: ReadSource): Promise<void> => {
    if (inFlight.current !== null) {
      return;
    }

    sequence.current += 1;

    const started = sequence.current;

    latestRead.current = started;
    setReadSource(source);

    let result: Awaited<ReturnType<typeof readDocumentPublication>> = {
      status: "failed",
    };

    try {
      result = await readDocumentPublication(documentId);
    } catch {
      // A failed read, as below.
    }

    if (latestRead.current === started) {
      setReadSource(null);
    }

    if (started !== sequence.current) {
      return;
    }

    if (result.status === "failed") {
      setFailureCount((count) => count + 1);
      setState((current) =>
        current.status === "ready" ? current : { status: "failed" },
      );

      return;
    }

    setState(result);
  };

  // What opening and closing do, whoever asked (the globe, the menu, Escape):
  // an opening reads the publication again, a closing drops a refusal the
  // user has seen.
  const onOpenedOrClosed = useEffectEvent((open: boolean): void => {
    if (open) {
      void refresh("open");
    } else if (inFlight.current === null) {
      // The user has seen the refusal; one that comes back after the
      // popover closed waits for the next opening.
      clearError();
    }
  });

  // After the commit that opened or closed it, as a task of its own: the
  // read starts state updates, which an effect body does not make directly.
  useEffect(() => {
    queueMicrotask(() => {
      onOpenedOrClosed(isOpen);
    });
  }, [isOpen]);

  if (state.status === "off" && !isOpen) {
    return null;
  }

  const getBody = (): ReactNode => {
    switch (state.status) {
      case "ready": {
        return (
          <>
            <PublishToWebSection
              documentId={documentId}
              publication={state.publication}
              isSaving={isSaving}
              run={runChange}
              announce={announce}
              onChange={onChange}
            />
            <div
              role="alert"
              className="text-[12.5px] wrap-break-word text-destructive empty:hidden"
            >
              {error !== null && <span key={error.id}>{error.text}</span>}
            </div>
            <p
              aria-live="polite"
              className="min-h-[1lh] text-[12.5px] wrap-break-word text-foreground-600"
            >
              {notice !== null && <span key={notice.id}>{notice.text}</span>}
            </p>
          </>
        );
      }
      case "off": {
        return (
          <p role="status" className="text-[13px] text-foreground-600">
            Web publishing is turned off.
          </p>
        );
      }
      case "failed":
      case "unknown": {
        const isFailureShown =
          state.status === "failed" && readSource !== "open";

        return (
          <>
            {isFailureShown && (
              <div className="flex flex-col gap-2">
                <p role="alert" className="text-[13px] text-destructive">
                  <span key={failureCount}>
                    Couldn&apos;t check whether this page is published.
                  </span>
                </p>
                <Button
                  type="button"
                  variant="outline"
                  aria-disabled={readSource !== null}
                  className={RETRY_BUTTON_CLASS}
                  onClick={() => {
                    if (readSource === null) {
                      void refresh("retry");
                    }
                  }}
                >
                  Try again
                </Button>
              </div>
            )}
            <p
              role="status"
              className="min-h-[1lh] text-[12.5px] text-foreground-600"
            >
              {(state.status === "unknown" || readSource !== null) &&
                "Checking whether this page is published…"}
            </p>
          </>
        );
      }
      default: {
        const exhaustive: never = state;

        return exhaustive;
      }
    }
  };

  return (
    <Popover
      open={isOpen}
      onOpenChange={(next) => {
        if (!next && state.status === "off") {
          focusAfterClose.current = getShareBesideGlobe(trigger.current);
        }

        setOpen(next);
      }}
    >
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                ref={trigger}
                type="button"
                variant="outline"
                size="icon"
                aria-label={text.label}
                data-published={isPublished}
                data-publish-to-web-trigger=""
                className="relative hidden size-[30px] text-foreground-600 md:inline-flex"
              >
                <Icon
                  name="globe"
                  className={cn("size-[15px]", isPublished && "text-published")}
                />
                {isPublished && (
                  <span
                    aria-hidden="true"
                    data-published-dot=""
                    className="absolute top-[5px] right-[5px] size-[6px] rounded-full bg-published ring-2 ring-background"
                  />
                )}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" aria-label={text.description}>
            {`${text.label} — ${text.description.toLowerCase()}`}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {isOpen && isPhoneWidth() && <PopoverAnchor virtualRef={moreOptions} />}
      <PopoverContent
        align="end"
        aria-label="Publish to web"
        collisionPadding={12}
        className="w-[360px] max-w-[calc(100vw-1.5rem)] gap-3 p-4 text-[13px]"
        ref={content}
        onCloseAutoFocus={(event) => {
          if (handFocusToMoreOptions(event)) {
            focusAfterClose.current = null;

            return;
          }

          const share = focusAfterClose.current;

          focusAfterClose.current = null;

          if (share === null) {
            return;
          }

          // The globe is going: focus that was in the popover or on the
          // globe (or fell to the body with them) moves to Share. Focus the
          // user put elsewhere — a click into the text closed the popover —
          // stays there.
          const active = document.activeElement;
          const isFocusLost =
            active === null ||
            active === document.body ||
            !active.isConnected ||
            content.current?.contains(active) === true ||
            trigger.current?.contains(active) === true;

          event.preventDefault();

          if (isFocusLost) {
            share.focus();
          }
        }}
      >
        {getBody()}
      </PopoverContent>
    </Popover>
  );
};

// Publish to web in the editor's top bar (ADR-0029), left of Share: a globe
// that opens a popover with the switch, the public link and "Update
// published version". Always there for the owner of a stored document
// outside Trash (the top bar leaves Trash out), so its place is kept from
// the first render: neutral while the publication is not read yet or the
// read failed, live — `--published` and a dot beside it, so colour is not
// the only cue, and the name "Published to the web" — while the document
// is published. Only a 404 ("web publishing is off") takes it away.
const PublishToWebButton: FC = () => {
  const { access, document } = useDocumentSave();

  if (access !== DocumentAccess.OWNER || document === null) {
    return null;
  }

  return <PublishToWebPopover documentId={document.id} />;
};

export { PublishToWebButton };
