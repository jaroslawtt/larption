import { type RefObject, useEffect, useRef, useState } from "react";
import { GENERIC_ERROR_MESSAGE } from "~/libs/packages/api/api";
import { type ActionResult } from "~/libs/types/types";

// How long a notice ("Copied", "Removed …") stays in the notice line.
const NOTICE_MS = 2000;

const SAVING_NOTICE = "Saving…";

// A line for a live region. The id changes with every message and the
// region renders the text in an element keyed by it, so the same text
// twice ("Copied", then "Copied" again) is a new node and is read out again.
type OneChangeMessage = {
  id: number;
  text: string;
};

// One change: the request, and what the control shows once the backend has
// made it.
type OneChangeOperation<T> = {
  request: () => Promise<ActionResult<T>>;
  onSuccess: (data: T) => void;
  // Read out once the change is made: "Removed ada@example.com".
  notice?: string;
};

type RunOneChange = <T>(operation: OneChangeOperation<T>) => void;

type OneChangeAtATime = {
  // A change is in flight: nothing else that changes the state starts.
  isSaving: boolean;
  // The last refusal, for a `role="alert"` region; null once a change passed.
  error: null | OneChangeMessage;
  // The notice line's message (`aria-live`): "Saving…", then the change's
  // own notice for a moment.
  notice: null | OneChangeMessage;
  run: RunOneChange;
  // A notice from the control itself ("Copied"); "Saving…" stays until the
  // change in flight is back.
  announce: (text: string) => void;
  clearError: () => void;
  // The change in flight, if any: a load waits for it.
  inFlight: RefObject<null | Promise<void>>;
};

// One change at a time, for the Share dialog and the Publish to web popover:
// while one is in flight every control that changes the state is inert
// (the caller makes it aria-disabled from `isSaving`; `run` ignores a second
// change), and the notice line says "Saving…". The caller shows only what
// the backend answered — nothing changes before the answer, so nothing has
// to be put back after a refusal. The state lives in the component that
// calls this, outside the content Radix unmounts on close, so a change
// still in flight keeps its "Saving…" over a close and an open.
const useOneChangeAtATime = (): OneChangeAtATime => {
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<null | OneChangeMessage>(null);
  const [notice, setNotice] = useState<null | OneChangeMessage>(null);
  const messageCount = useRef(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const inFlight = useRef<null | Promise<void>>(null);

  const isMounted = useRef(false);

  // A notice timer left running past unmount would set state on a component
  // that is gone (and, in tests, after the environment's window is torn down).
  // A change still in flight at unmount settles later: `showNotice` then
  // starts no new timer.
  useEffect(() => {
    isMounted.current = true;

    return (): void => {
      isMounted.current = false;
      clearTimeout(noticeTimer.current);
    };
  }, []);

  const toMessage = (text: string): OneChangeMessage => {
    messageCount.current += 1;

    return { id: messageCount.current, text };
  };

  const showNotice = (text: string, isLasting = false): void => {
    clearTimeout(noticeTimer.current);
    setNotice(text === "" ? null : toMessage(text));

    if (!isLasting && text !== "" && isMounted.current) {
      noticeTimer.current = setTimeout(() => {
        setNotice(null);
      }, NOTICE_MS);
    }
  };

  const run: RunOneChange = ({
    request,
    onSuccess,
    notice: doneNotice = "",
  }) => {
    if (inFlight.current !== null) {
      return;
    }

    setIsSaving(true);
    showNotice(SAVING_NOTICE, true);

    let task: null | Promise<void> = null;
    const settle = async (): Promise<void> => {
      // Yield first, so `inFlight` holds this change before it can settle:
      // a request that throws at once would otherwise run `finally` before
      // the assignment below and leave the controls inert for good.
      await Promise.resolve();

      try {
        const result = await request();

        if (result.status === "error") {
          setError(toMessage(result.message));
          showNotice("");

          return;
        }

        setError(null);
        onSuccess(result.data);
        showNotice(doneNotice);
      } catch {
        setError(toMessage(GENERIC_ERROR_MESSAGE));
        showNotice("");
      } finally {
        if (inFlight.current === task) {
          inFlight.current = null;
        }

        setIsSaving(false);
      }
    };

    task = settle();
    inFlight.current = task;
  };

  const announce = (text: string): void => {
    if (inFlight.current === null) {
      showNotice(text);
    }
  };

  const clearError = (): void => {
    setError(null);
  };

  return { isSaving, error, notice, run, announce, clearError, inFlight };
};

export { type RunOneChange, useOneChangeAtATime };
