"use client";
import { DocumentAccess } from "@shared/index";
import {
  createContext,
  type Dispatch,
  type FC,
  type ReactNode,
  type SetStateAction,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  handGlobeFocusToShare,
  readDocumentPublication,
} from "../../helpers/helpers";
import { type DocumentPublicationState } from "../../types/types";
import { useDocumentSave } from "../document-save-provider/document-save-provider";

type DocumentPublication = {
  state: DocumentPublicationState;
  setState: Dispatch<SetStateAction<DocumentPublicationState>>;
  // The popover is open. Lifted out of the globe, which is hidden below
  // 768 px, so the "More options" menu opens it too (spec mobile-layout,
  // critic objection 3). Opening or closing through here does what the
  // globe's own click does: it reads the publication again on opening.
  isOpen: boolean;
  setOpen: (isOpen: boolean) => void;
};

// Outside a provider (the offline pages, a component's own test) there is
// no Publish to web, and nothing to keep in sync.
const DocumentPublicationContext = createContext<DocumentPublication>({
  state: { status: "off" },
  setState: () => undefined,
  isOpen: false,
  setOpen: () => undefined,
});

type Properties = {
  // The document is in Trash: its publication read would be a 404, which
  // must not read as "publishing is off". Restore (router.refresh) turns it
  // false, and the read happens then.
  isDisabled?: boolean;
  children: ReactNode;
};

// The owner's web publication for the whole editor page (ADR-0029), so the
// top bar's Publish to web button and the options menu's Move to Trash share
// it. Inside DocumentSaveProvider: the document's id and the access come
// from it.
//
// Read once on the client after the page has mounted, for the owner of a
// stored document only, so the server render and router.refresh do not
// wait for a second request: the globe is drawn at once, neutral
// ("unknown"), and turns live if the answer says published. A new
// document's read happens once its first edit has created it. The answer
// is taken only while the state is still unknown or failed: once the
// popover's own read or a change has answered, the publication is known and
// a later answer to this earlier read would undo it (a change starts only
// from a known publication, and a failed read never replaces one).
const DocumentPublicationProvider: FC<Properties> = ({
  isDisabled = false,
  children,
}) => {
  const { access, document } = useDocumentSave();
  const [state, setState] = useState<DocumentPublicationState>({
    status: "unknown",
  });
  const [isOpen, setOpen] = useState(false);
  const documentId = document?.id ?? null;

  // Not keyed by the state: the popover's own read turning it failed must
  // not cancel this one, whose answer is still wanted then.
  useEffect(() => {
    if (isDisabled || documentId === null || access !== DocumentAccess.OWNER) {
      return;
    }

    let isCurrent = true;
    const load = async (): Promise<void> => {
      let next: DocumentPublicationState = { status: "failed" };

      try {
        const result = await readDocumentPublication(documentId);

        next = result.status === "failed" ? next : result;
      } catch {
        // A failed read: the globe stays neutral, its popover reads again.
      }

      if (!isCurrent) {
        return;
      }

      setState((current) =>
        current.status === "unknown" || current.status === "failed"
          ? next
          : current,
      );

      if (next.status === "off") {
        // The globe goes now: focus on it moves to Share first.
        handGlobeFocusToShare();
      }
    };

    void load();

    return (): void => {
      isCurrent = false;
    };
  }, [isDisabled, documentId, access]);

  const value = useMemo(
    () => ({ state, setState, isOpen, setOpen }),
    [state, isOpen],
  );

  return (
    <DocumentPublicationContext value={value}>
      {children}
    </DocumentPublicationContext>
  );
};

const useDocumentPublication = (): DocumentPublication => {
  return useContext(DocumentPublicationContext);
};

export { DocumentPublicationProvider, useDocumentPublication };
