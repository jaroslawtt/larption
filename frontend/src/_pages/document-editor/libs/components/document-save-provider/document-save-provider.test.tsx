import {
  ACCEPTED_PREVIOUS_SCHEMA_VERSIONS,
  COLLABORATION_FRAGMENT_NAME,
  decodeCollaborationState,
  documentContentToYXmlFragment,
  documentContentValidationSchema,
  getDocumentSchemaVersion,
  yXmlFragmentToDocumentContent,
} from "@shared/index";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
// IDBKeyRange и прочие глобали IndexedDB; база — новая IDBFactory на тест.
import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { type FC, type ReactElement, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { RESTORED_DOCUMENT_RELOAD_DELAY } from "../../constants/constants";
import { type CollaborationConnection } from "../../helpers/create-collaboration-connection.helper";
import { reloadPage } from "../../helpers/reload-page.helper";
import {
  type CollaborationConnectionState,
  type CollaborationFinalStatus,
} from "../../types/types";
import { SaveStatus } from "../save-status/save-status";
import { TrashedDocumentBanner } from "../trashed-document-banner/trashed-document-banner";
import {
  DocumentSaveProvider,
  useDocumentSave,
} from "./document-save-provider";
import {
  appendLocalUpdates,
  createLocalCopy,
} from "~/libs/packages/local-copies/libs/packages/local-copy-store/local-copy-store";
import {
  type LocalCopy,
  type LocalCopyKey,
  readLocalCopies,
} from "~/libs/packages/local-copies/local-copies";
import { readOfflineSnapshot } from "~/libs/packages/offline-snapshots/offline-snapshots";
import {
  documentCreateAction,
  documentsRestoreAction,
} from "~/packages/documents/documents";

// Присутствие страницы (тикет collaboration/04) и локальная копия
// неподтверждённых правок (ADR-0014, тикет offline-resilience/01).

// Один router на все рендеры, как у Next: эффект соединения зависит от него.
const router = vi.hoisted(() => ({
  refresh: (): void => undefined,
  push: vi.fn<(href: string) => void>(),
}));

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => router),
}));

vi.mock("~/packages/documents/documents", () => ({
  documentCreateAction: vi.fn(() => new Promise(() => undefined)),
  collaborationTicketAction: vi.fn(),
  collaborationTicketAfterLeavingAction: vi.fn(),
  documentsRestoreAction: vi.fn(),
  documentsPurgeAction: vi.fn(),
}));

vi.mock("../../helpers/reload-page.helper", () => ({ reloadPage: vi.fn() }));

// Что сделать сразу после следующего чтения копий: живая вторая вкладка
// пишет в свою запись между чтением и перехватом.
const readHook = vi.hoisted(() => ({
  next: null as (() => Promise<void>) | null,
}));

// Каждый писатель страницы с ключом и вызовами его методов: какие записи
// держит писатель брошенных копий (keep) и что он делает.
const writerSpy = vi.hoisted(() => ({
  writers: [] as {
    key: { userId: string; documentKey: string; pageId: string };
    calls: { name: string; args: unknown[] }[];
  }[],
}));

vi.mock("~/libs/packages/local-copies/local-copies", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/libs/packages/local-copies/local-copies")
    >();

  return {
    ...actual,
    createLocalCopyWriter: (
      options: Parameters<typeof actual.createLocalCopyWriter>[0],
    ): ReturnType<typeof actual.createLocalCopyWriter> => {
      const writer = actual.createLocalCopyWriter(options);
      const calls: { name: string; args: unknown[] }[] = [];

      writerSpy.writers.push({ key: options.key, calls });

      return Object.fromEntries(
        Object.entries(writer).map(([name, member]) => [
          name,
          typeof member === "function"
            ? (...args: unknown[]): unknown => {
                calls.push({ name, args });

                return (member as (...rest: unknown[]) => unknown)(...args);
              }
            : member,
        ]),
      ) as typeof writer;
    },
    readLocalCopies: async (
      query: Parameters<typeof actual.readLocalCopies>[0],
    ): Promise<LocalCopy[]> => {
      const copies = await actual.readLocalCopies(query);
      const hook = readHook.next;

      readHook.next = null;
      await hook?.();

      return copies;
    },
  };
});

const afterNextRead = (hook: () => Promise<void>): void => {
  readHook.next = hook;
};

// Соединение с комнатой проверяется в своём тесте
// (create-collaboration-connection.helper.test.ts); здесь — подделка с тем
// же учётом правок: всё, что применено не комнатой, — своя правка
// (`made`), ack подтверждает всё сделанное, статус — как у настоящего.
type FakeConnection = Omit<CollaborationConnection, "provider"> & {
  options: Parameters<
    typeof import("../../helpers/create-collaboration-connection.helper").createCollaborationConnection
  >[0];
  // Что было, когда соединение собралось открыть сокет: после первого
  // ticket и onGeneration (ADR-0017, решение 6), то есть то, что уйдёт
  // в комнату с sync step 2.
  madeAtOpen: number;
  textAtOpen: string;
  knownClientIdsAtOpen: number[];
  sync: (room: Y.Doc) => void;
  // Как настоящее соединение: комната, в чьём sync step 1 нет клиента из
  // knownClientIds, пересобрана — reloaded-elsewhere, ничего не слито.
  syncChecked: (room: Y.Doc) => void;
  goOffline: () => void;
  relay: (update: Uint8Array) => void;
  ack: () => void;
};

const fake = vi.hoisted(() => ({
  connections: [] as unknown[],
  ROOM: Symbol("room"),
  // Поколение, на которое backend выдаёт ticket (ADR-0017, решение 6).
  generation: "11111111-2222-4333-8444-555555555555",
}));

vi.mock("../../helpers/create-collaboration-connection.helper", async () => {
  const { Awareness: PageAwareness } = await import("y-protocols/awareness");
  const yjs = await import("yjs");

  return {
    createPendingChanges: () => ({ made: 0, confirmed: 0 }),
    createCollaborationConnection: vi.fn(
      (options: FakeConnection["options"]): FakeConnection => {
        const { pendingChanges, document } = options;
        let isSynced = false;
        let isOffline = false;
        let finalStatus: CollaborationFinalStatus | null = null;
        const getState = (): CollaborationConnectionState => {
          const hasUnconfirmedChanges =
            options.access !== "viewer" &&
            pendingChanges.made > pendingChanges.confirmed;

          return {
            status:
              finalStatus ??
              (isOffline
                ? "offline"
                : isSynced
                  ? hasUnconfirmedChanges
                    ? "saving"
                    : "saved"
                  : "connecting"),
            isSynced,
            hasUnconfirmedChanges,
            hasChanged: false,
          };
        };
        const emit = (): void => {
          options.onStateChange(getState());
        };
        const onUpdate = (_update: Uint8Array, origin: unknown): void => {
          if (origin !== fake.ROOM) {
            pendingChanges.made += 1;
          }

          emit();
        };

        document.on("update", onUpdate);

        const connection: FakeConnection = {
          options,
          madeAtOpen: pendingChanges.made,
          textAtOpen: document.getText("t").toString(),
          knownClientIdsAtOpen: [...options.knownClientIds],
          awareness: options.awareness ?? new PageAwareness(document),
          // Первая попытка: ticket называет поколение, страница узнаёт его
          // до открытия сокета (как настоящее соединение).
          connect: vi.fn(() => {
            if (options.generation.current === null) {
              options.generation.current = fake.generation;
              options.onGeneration?.(fake.generation);
            }

            connection.madeAtOpen = pendingChanges.made;
            connection.textAtOpen = document.getText("t").toString();
            connection.knownClientIdsAtOpen = [...options.knownClientIds];
            emit();
          }),
          sync: (room): void => {
            yjs.applyUpdate(document, yjs.encodeStateAsUpdate(room), fake.ROOM);
            isSynced = true;
            isOffline = false;
            emit();
          },
          syncChecked: (room): void => {
            const roomClients = yjs.decodeStateVector(
              yjs.encodeStateVector(room),
            );

            if (
              [...options.knownClientIds].some(
                (client) => !roomClients.has(client),
              )
            ) {
              finalStatus = "reloaded-elsewhere";
              emit();

              return;
            }

            connection.sync(room);
          },
          goOffline: (): void => {
            isOffline = true;
            emit();
          },
          relay: (update): void => {
            yjs.applyUpdate(document, update, fake.ROOM);
          },
          ack: (): void => {
            pendingChanges.confirmed = pendingChanges.made;
            emit();
          },
          fail: vi.fn((status: CollaborationFinalStatus) => {
            finalStatus = status;
            emit();
          }),
          destroy: vi.fn(() => {
            document.off("update", onUpdate);
          }),
        };

        fake.connections.push(connection);

        return connection;
      },
    ),
  };
});

const USER = { id: "user-id", name: "Ada Lovelace" };
const DOCUMENT = { id: "0b8f2c1e-5d4a-4f3b-9c2d-1e0f9a8b7c6d", version: 1 };
const DOCUMENT_KEY = `document:${DOCUMENT.id}` as const;

// y-protocols' Awareness checks its states every outdatedTimeout / 10.
const AWARENESS_CHECK_INTERVAL = 3000;

const seen: (Awareness | null)[] = [];
const pages: ReturnType<typeof useDocumentSave>[] = [];

const Probe: FC = () => {
  const save = useDocumentSave();

  seen.push(save.presence?.awareness ?? null);
  pages.push(save);

  return null;
};

const getConnections = (): FakeConnection[] => {
  return fake.connections as FakeConnection[];
};

const getLastConnection = (): FakeConnection => {
  const connection = getConnections().at(-1);

  if (connection === undefined) {
    throw new Error("Соединения нет");
  }

  return connection;
};

const readCopies = (): Promise<LocalCopy[]> => {
  return readLocalCopies({ userId: USER.id, documentKey: DOCUMENT_KEY });
};

const getCopyText = (copy: LocalCopy | undefined): string => {
  const doc = new Y.Doc();

  if (copy !== undefined) {
    Y.applyUpdate(doc, Y.mergeUpdates([copy.base, ...copy.updates]));
  }

  return doc.getText("t").toString();
};

// Комната с текстом «Hello».
const createRoom = (): Y.Doc => {
  const room = new Y.Doc();

  room.getText("t").insert(0, "Hello");

  return room;
};

// Запись прошлой страницы: всё, что она видела, — комнату и свою правку.
const seedCopy = async (
  pageId: string,
  room: Y.Doc,
  typed: string,
  schemaVersion?: string,
  generation?: string,
): Promise<LocalCopyKey> => {
  const previous = new Y.Doc();

  Y.applyUpdate(previous, Y.encodeStateAsUpdate(room));
  previous.getText("t").insert(previous.getText("t").length, typed);

  const key = { userId: USER.id, documentKey: DOCUMENT_KEY, pageId };

  await createLocalCopy({
    ...key,
    base: Y.encodeStateAsUpdate(previous),
    knownClientIds: [room.clientID, previous.clientID],
    schemaVersion:
      schemaVersion ??
      (await import("@shared/index")).getDocumentSchemaVersion(),
    ...(generation === undefined ? {} : { generation }),
  });

  return key;
};

const renderPage = (
  access: "editor" | "owner" | "viewer" = "editor",
): ReturnType<typeof render> => {
  return render(
    <DocumentSaveProvider document={DOCUMENT} access={access} user={USER}>
      <Probe />
      <SaveStatus />
    </DocumentSaveProvider>,
  );
};

const getPage = (): ReturnType<typeof useDocumentSave> => {
  const page = pages.at(-1);

  if (page === undefined) {
    throw new Error("Страницы нет");
  }

  return page;
};

const typeInPage = (text: string): void => {
  act(() => {
    const yText = getPage().yDocument.getText("t");

    yText.insert(yText.length, text);
  });
};

// Правка другого клиента, которую комната рассылает.
const relayFromRoom = (room: Y.Doc, text: string): void => {
  const before = Y.encodeStateVector(room);

  room.getText("t").insert(room.getText("t").length, text);
  act(() => {
    getLastConnection().relay(Y.encodeStateAsUpdate(room, before));
  });
};

// Секунда до записи копии и 1.5 s до отказа от чтения — поддельные
// setTimeout/clearTimeout; IndexedDB (fake-indexeddb) идёт через настоящий
// setImmediate. Под поддельным setTimeout waitFor из testing-library не
// заканчивается (его asyncWrapper ждёт setTimeout(0)): такие тесты ждут
// через settle и advance.
const useFakeTimeouts = (): void => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
};

// Задачи IndexedDB и обещания после них.
const flushTasks = async (): Promise<void> => {
  for (let index = 0; index < 30; index += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
};

const settle = async (): Promise<void> => {
  await act(flushTasks);
};

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await flushTasks();
  });
};

// Страница открыта, копии прочитаны, соединение есть и синхронизировано.
const renderSynced = async (
  room: Y.Doc,
  access: "editor" | "owner" | "viewer" = "editor",
): Promise<FakeConnection> => {
  renderPage(access);
  await settle();

  const connection = getLastConnection();

  act(() => {
    connection.sync(room);
  });

  return connection;
};

const dispatchBeforeUnload = (): boolean => {
  const event = new Event("beforeunload", { cancelable: true });

  window.dispatchEvent(event);

  return event.defaultPrevented;
};

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  // A hook an earlier test armed and never reached must not fire here.
  readHook.next = null;
  writerSpy.writers.length = 0;
  // A test that created a document left the address at /documents/<id>
  // (history.replaceState); the next draft page would take itself for a
  // draft shown at a document's address and reload.
  window.history.replaceState(null, "", "/documents/new");
  // Страница прошлого теста, размонтированная после её afterEach, могла
  // открыть соединение sendAfterLeaving.
  fake.connections.length = 0;
});

afterEach(() => {
  seen.length = 0;
  pages.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(reloadPage).mockClear();
});

describe("DocumentSaveProvider: присутствие", () => {
  it("в StrictMode создаётся одно Awareness: лишнего таймера проверки нет", () => {
    const setInterval = vi.spyOn(globalThis, "setInterval");
    const { unmount } = render(
      <StrictMode>
        <DocumentSaveProvider document={null} access="owner" user={USER}>
          <Probe />
        </DocumentSaveProvider>
      </StrictMode>,
    );
    const checks = setInterval.mock.calls.filter(
      ([, delay]) => delay === AWARENESS_CHECK_INTERVAL,
    );

    expect(checks).toHaveLength(1);
    expect(new Set(seen).size).toBe(1);
    unmount();
  });

  it("уходит со страницей: после размонтирования Awareness уничтожено", async () => {
    const { unmount } = render(
      <DocumentSaveProvider document={null} access="owner" user={USER}>
        <Probe />
      </DocumentSaveProvider>,
    );
    const awareness = seen.at(-1);
    let isDestroyed = false;

    awareness?.on("destroy", () => {
      isDestroyed = true;
    });

    expect(awareness?.getLocalState()).not.toBeNull();

    unmount();
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(isDestroyed).toBe(true);
    expect(awareness?.getLocalState()).toBeNull();
  });
});

describe("DocumentSaveProvider: уведомления о комментариях (ADR-0019, тикет comments/03)", () => {
  const notice = {
    threadId: "00000000-0000-4000-8000-0000000000aa",
    version: 3,
    deleted: false,
  };

  it("подписчик слышит уведомление и «перечитать всё» соединения страницы; после отписки — ничего; без рендера страницы", async () => {
    const connection = await renderSynced(createRoom());
    const events: unknown[] = [];
    const unsubscribe = getPage().subscribeToComments((event) => {
      events.push(event);
    });
    const renders = pages.length;

    act(() => {
      connection.options.onCommentNotice?.(notice);
      connection.options.onCommentsResync?.();
    });

    expect(events).toEqual([{ type: "notice", notice }, { type: "resync" }]);
    // Состояния React на каждое уведомление нет: страница не перерисована.
    expect(pages).toHaveLength(renders);

    unsubscribe();
    act(() => {
      connection.options.onCommentNotice?.({ ...notice, version: 4 });
    });

    expect(events).toHaveLength(2);
  });

  it("слушатель, который бросает, не мешает остальным; подписка стабильна между рендерами", async () => {
    const connection = await renderSynced(createRoom());
    const heard: unknown[] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    getPage().subscribeToComments(() => {
      throw new Error("boom");
    });
    getPage().subscribeToComments((event) => {
      heard.push(event);
    });
    act(() => {
      connection.options.onCommentNotice?.(notice);
    });
    typeInPage("x");

    expect(heard).toEqual([{ type: "notice", notice }]);
    expect(error).toHaveBeenCalled();
    expect(pages.at(-1)?.subscribeToComments).toBe(
      pages.at(0)?.subscribeToComments,
    );
  });

  it("соединение sendAfterLeaving уведомлений не слушает", async () => {
    useFakeTimeouts();

    const room = createRoom();
    const page = renderPage();

    await settle();

    const connection = getLastConnection();

    act(() => {
      connection.sync(room);
      connection.goOffline();
    });
    typeInPage(" world");
    await settle();
    page.unmount();
    await settle();

    const leaving = getLastConnection();

    expect(leaving).not.toBe(connection);
    expect(leaving.options.onCommentNotice).toBeUndefined();
    expect(leaving.options.onCommentsResync).toBeUndefined();
    expect(connection.options.onCommentNotice).toBeDefined();
  });
});

describe("DocumentSaveProvider: waitForSavedChanges", () => {
  it("saved: сразу без правок и после ack; final: окончательный статус раньше ack", async () => {
    await renderSynced(createRoom());
    await expect(getPage().waitForSavedChanges()).resolves.toEqual({
      status: "saved",
    });

    // Правка без ack: ждём; ack даёт saved.
    getLastConnection().options.pendingChanges.made = 1;

    const waitingForAck = getPage().waitForSavedChanges();

    act(() => {
      getLastConnection().ack();
    });
    await expect(waitingForAck).resolves.toEqual({ status: "saved" });

    // Ещё одна правка, но соединение кончилось насовсем: ничего не
    // сохранится, это не «сохранено».
    getLastConnection().options.pendingChanges.made = 2;

    const waitingForEnd = getPage().waitForSavedChanges();

    act(() => {
      getLastConnection().fail("invalid-change");
    });
    await expect(waitingForEnd).resolves.toEqual({ status: "final" });
    await expect(getPage().waitForSavedChanges()).resolves.toEqual({
      status: "final",
    });
  });
});

describe("DocumentSaveProvider: текст комментария и поколение (ADR-0019, тикет comments/04)", () => {
  it("beforeunload спрашивает, пока в панели есть неотправленный текст, и не спрашивает без него", async () => {
    await renderSynced(createRoom());

    expect(dispatchBeforeUnload()).toBe(false);

    act(() => {
      getPage().setHasUnsentCommentText(true);
    });

    expect(dispatchBeforeUnload()).toBe(true);

    act(() => {
      getPage().setHasUnsentCommentText(false);
    });

    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("Reload без вопроса пропускает один beforeunload и при неотправленном тексте", async () => {
    await renderSynced(createRoom());
    act(() => {
      getPage().setHasUnsentCommentText(true);
    });
    act(() => {
      getPage().reloadWithoutPrompt();
    });

    expect(dispatchBeforeUnload()).toBe(false);
    expect(dispatchBeforeUnload()).toBe(true);
  });

  it("Reload без вопроса грузит адрес без ?history и &compare: после restored история не открывается снова", async () => {
    const before = `${window.location.pathname}${window.location.search}`;
    const seen: string[] = [];

    vi.mocked(reloadPage).mockImplementation(() => {
      seen.push(`${window.location.pathname}${window.location.search}`);
    });
    window.history.replaceState(
      null,
      "",
      "/documents/doc-1?space=s1&history=v1&compare=previous#top",
    );

    try {
      await renderSynced(createRoom());
      act(() => {
        getPage().reloadWithoutPrompt();
      });

      expect(seen).toEqual(["/documents/doc-1?space=s1"]);
      expect(window.location.hash).toBe("#top");
    } finally {
      vi.mocked(reloadPage).mockReset();
      window.history.replaceState(null, "", before);
    }
  });

  it("getGeneration отдаёт поколение, названное первым билетом", async () => {
    await renderSynced(createRoom());

    expect(getPage().getGeneration()).toEqual(expect.any(String));
  });
});

describe("DocumentSaveProvider: локальная копия", () => {
  it("правка editor'а без ack создаёт запись с base через секунду; обновление из комнаты дописывается; ack — запись удалена", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await renderSynced(room);

    expect(await readCopies()).toEqual([]);

    typeInPage(" world");
    await advance(999);

    expect(await readCopies()).toEqual([]);

    await advance(1);

    const [copy] = await readCopies();

    expect(copy?.updates).toEqual([]);
    expect(getCopyText(copy)).toBe("Hello world");

    relayFromRoom(room, "!");
    await settle();

    const [updated, ...rest] = await readCopies();

    expect(rest).toHaveLength(0);
    expect(updated?.updates).toHaveLength(1);
    // Порядок одновременных вставок решает Yjs; копия — тот же Y.Doc.
    expect(getCopyText(updated)).toBe(
      getPage().yDocument.getText("t").toString(),
    );
    expect(getCopyText(updated)).toContain("!");

    act(() => {
      getLastConnection().ack();
    });
    await settle();

    expect(await readCopies()).toEqual([]);
  });

  it("документ без неподтверждённых правок записи не имеет: обновления комнаты не пишутся", async () => {
    const room = createRoom();

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    act(() => {
      getLastConnection().sync(room);
    });
    relayFromRoom(room, "!");
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(await readCopies()).toEqual([]);
  });

  it("viewer с записью этого документа: ничего не применено к Y.Doc страницы и не записано, hasLocalCopy", async () => {
    const room = createRoom();
    const seeded = await seedCopy("previous-page", room, " world");
    const [before] = await readCopies();

    renderPage("viewer");

    // Копия не применяется: соединение создано сразу, Y.Doc пуст, правок нет.
    expect(getConnections()).toHaveLength(1);
    expect(getLastConnection().textAtOpen).toBe("");
    expect(getLastConnection().madeAtOpen).toBe(0);

    await waitFor(() => {
      expect(getPage().hasLocalCopy).toBe(true);
    });

    act(() => {
      getLastConnection().sync(room);
    });
    relayFromRoom(room, "!");

    const copies = await readCopies();

    expect(copies.map(({ pageId }) => pageId)).toEqual([seeded.pageId]);
    expect(copies[0]?.revision).toBe(before?.revision);
    expect(getPage().yDocument.getText("t").toString()).toBe("Hello!");
    expect(getLastConnection().options.pendingChanges.made).toBe(0);
  });

  it("копия прошлой страницы применяется до создания соединения: made больше на один, не на два; Saving…, пока нет ack", async () => {
    const room = createRoom();
    const seeded = await seedCopy("previous-page", room, " world");

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    const connection = getLastConnection();

    expect(connection.textAtOpen).toBe("Hello world");
    expect(connection.madeAtOpen).toBe(1);

    act(() => {
      connection.sync(room);
    });

    expect(connection.options.pendingChanges.made).toBe(1);
    expect(screen.getByText("Saving…")).toBeInTheDocument();
    expect(screen.queryByText("Saved")).toBeNull();

    // Запись страницы перехватила прочитанную и не получила её обновлений
    // второй раз: применённое с LOCAL_COPY_ORIGIN не дописывается.
    await waitFor(async () => {
      const copies = await readCopies();

      expect(copies).toHaveLength(1);
      expect(copies[0]?.pageId).not.toBe(seeded.pageId);
      expect(copies[0]?.updates).toEqual([]);
      expect(getCopyText(copies[0])).toBe("Hello world");
    });

    act(() => {
      connection.ack();
    });

    expect(screen.getByText("Saved")).toBeInTheDocument();
    await waitFor(async () => {
      expect(await readCopies()).toEqual([]);
    });
  });

  it("knownClientIds из копии доходят до соединения", async () => {
    const room = createRoom();

    await seedCopy("previous-page", room, " world");

    const [copy] = await readCopies();

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    expect(getLastConnection().knownClientIdsAtOpen).toEqual(
      expect.arrayContaining(copy?.knownClientIds ?? [-1]),
    );
  });

  it("две страницы одного документа пишут две записи; третья сливает обе, удаляет только неизменённую, а живая страница пишет свою заново", async () => {
    useFakeTimeouts();

    const room = createRoom();
    const first = renderPage();

    await settle();

    expect(getConnections()).toHaveLength(1);

    const firstConnection = getLastConnection();
    const firstPage = getPage();

    act(() => {
      firstConnection.sync(room);
    });

    const second = renderPage();

    await settle();

    expect(getConnections()).toHaveLength(2);

    const secondConnection = getLastConnection();
    const secondPage = getPage();

    act(() => {
      secondConnection.sync(room);
      firstPage.yDocument.getText("t").insert(5, " one");
      secondPage.yDocument.getText("t").insert(0, "Two ");
    });

    await advance(1000);

    expect(await readCopies()).toHaveLength(2);

    const before = await readCopies();
    const firstCopy = before.find((copy) => getCopyText(copy).endsWith("one"));
    const secondCopy = before.find((copy) =>
      getCopyText(copy).startsWith("Two"),
    );

    // Третья страница читает обе; вторая, живая, пишет после этого чтения.
    afterNextRead(async () => {
      act(() => {
        secondPage.yDocument.getText("t").insert(9, "!");
      });
      await flushTasks();

      const changed = (await readCopies()).find(
        ({ pageId }) => pageId === secondCopy?.pageId,
      );

      expect(changed?.revision).not.toBe(secondCopy?.revision);
    });

    renderPage();
    // Чтение ждёт правку второй страницы и её запись.
    await settle();
    await settle();

    expect(getConnections()).toHaveLength(3);

    expect(getLastConnection().textAtOpen).toBe("Two Hello one");
    expect(getLastConnection().madeAtOpen).toBe(2);

    await settle();

    const after = await readCopies();
    const firstAfter = after.find(({ pageId }) => pageId === firstCopy?.pageId);
    const secondAfter = after.find(
      ({ pageId }) => pageId === secondCopy?.pageId,
    );

    // Своя запись третьей, вторая (изменённая после чтения) осталась.
    // Первая не менялась — третья её удалила, и живая первая страница,
    // чьи правки так и не подтверждены, записала её заново.
    expect(after).toHaveLength(3);
    expect(secondAfter).toBeDefined();
    expect(firstAfter).toBeDefined();
    expect(firstAfter?.revision).not.toBe(firstCopy?.revision);

    first.unmount();
    second.unmount();
  });

  it("beforeunload: при записанной копии не спрашивает; пока запись не заведена или дописывание в полёте — спрашивает", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());
    typeInPage(" world");

    // Первая секунда: запись ещё не заведена — спрашивает, как раньше.
    await advance(999);

    expect(dispatchBeforeUnload()).toBe(true);

    await advance(1);

    expect(await readCopies()).toHaveLength(1);
    expect(dispatchBeforeUnload()).toBe(false);

    // Дописывание в полёте: последние символы ещё не в IndexedDB.
    typeInPage("!");

    expect(dispatchBeforeUnload()).toBe(true);

    await settle();

    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("beforeunload: при отказе записи (QuotaExceededError) спрашивает", async () => {
    useFakeTimeouts();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await renderSynced(createRoom());
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    typeInPage(" world");
    await advance(1000);

    expect(await readCopies()).toEqual([]);
    expect(dispatchBeforeUnload()).toBe(true);
  });

  it("QuotaExceededError посреди сессии: запись была, дописывание и новая запись упали — beforeunload спрашивает", async () => {
    useFakeTimeouts();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const connection = await renderSynced(createRoom());

    act(() => {
      connection.goOffline();
    });
    typeInPage(" world");
    await settle();

    expect(await readCopies()).toHaveLength(1);
    expect(dispatchBeforeUnload()).toBe(false);

    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });

    typeInPage("!");
    await settle();

    // Дописывание и запись заново — обе упёрлись в квоту.
    expect(put.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(dispatchBeforeUnload()).toBe(true);
  });

  it("IndexedDB нет: как раньше — соединение сразу, закрытие вкладки спрашивает", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("indexedDB", undefined);

    renderPage();

    expect(getConnections()).toHaveLength(1);

    act(() => {
      getLastConnection().sync(createRoom());
    });
    typeInPage(" world");

    expect(dispatchBeforeUnload()).toBe(true);
  });

  it("конечный статус без копии — Reload", async () => {
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    act(() => {
      getLastConnection().sync(createRoom());
      getLastConnection().fail("invalid-change");
    });

    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Discard changes" }),
    ).toBeNull();
  });

  it("конечный статус при копии: Discard changes вместо Reload; удаляет свою и прочитанные записи, кроме изменённой второй вкладкой, и перезагружает", async () => {
    const room = createRoom();

    await seedCopy("previous-page", room, " world");

    const live = await seedCopy("live-page", room, " again");

    afterNextRead(async () => {
      await appendLocalUpdates({
        key: live,
        updates: [],
        knownClientIds: [1, 2, 3],
      });
    });
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    act(() => {
      getLastConnection().sync(room);
    });

    // Перехват: прочитанная неизменённая удалена, своя записана.
    await waitFor(async () => {
      const pageIds = (await readCopies()).map(({ pageId }) => pageId);

      expect(pageIds).toHaveLength(2);
      expect(pageIds).toContain(live.pageId);
      expect(pageIds).not.toContain("previous-page");
    });

    act(() => {
      getLastConnection().fail("invalid-change");
    });

    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

    act(() => {
      screen.getByRole("button", { name: "Discard changes" }).click();
    });

    await waitFor(() => {
      expect(reloadPage).toHaveBeenCalledTimes(1);
    });

    const left = await readCopies();

    expect(left.map(({ pageId }) => pageId)).toEqual([live.pageId]);
    // Перезагрузка кнопкой не спрашивает.
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("после ack копия снимается сразу: обновление комнаты в этот момент записи не заводит", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await seedCopy("previous-page", room, " world");
    await renderSynced(room);
    await settle();

    expect(
      (await readCopies()).some(({ pageId }) => pageId !== "previous-page"),
    ).toBe(true);

    act(() => {
      getLastConnection().ack();
    });
    relayFromRoom(room, "!");
    await advance(1000);

    expect(await readCopies()).toEqual([]);
  });

  it("онлайн: правка, подтверждённая за секунду, записи не заводит и ничего не пишет", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());

    const put = vi.spyOn(IDBObjectStore.prototype, "put");

    typeInPage(" world");
    await advance(999);
    act(() => {
      getLastConnection().ack();
    });
    await advance(1000);

    // Only the local copies' stores: the offline snapshot is another
    // database and writes by its own interval (ADR-0023).
    expect(
      (put.mock.contexts as IDBObjectStore[]).filter(
        ({ name }) => name === "copies" || name === "updates",
      ),
    ).toEqual([]);
    expect(await readCopies()).toEqual([]);
  });

  it("офлайн: запись заводится сразу, не через секунду", async () => {
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    act(() => {
      getLastConnection().sync(createRoom());
      getLastConnection().goOffline();
    });
    typeInPage(" world");

    await waitFor(
      async () => {
        expect(await readCopies()).toHaveLength(1);
      },
      { timeout: 500 },
    );
  });

  it("неподтверждённая правка, затем обрыв: ждущая запись заводится сразу", async () => {
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    act(() => {
      getLastConnection().sync(createRoom());
    });
    typeInPage(" world");
    act(() => {
      getLastConnection().goOffline();
    });

    await waitFor(
      async () => {
        expect(await readCopies()).toHaveLength(1);
      },
      { timeout: 500 },
    );
  });

  it("конечный статус, не связанный с копией (rate-limited), при копии: Reload и Discard changes", async () => {
    const room = createRoom();

    await seedCopy("previous-page", room, " world");
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    act(() => {
      getLastConnection().sync(room);
      getLastConnection().fail("rate-limited");
    });

    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Discard changes" }),
    ).toBeInTheDocument();
  });

  it("чтение копий зависло: через 1.5 s соединение без копии; поздний ответ не применяется", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await seedCopy("previous-page", room, " world");

    let release = (): void => undefined;

    afterNextRead(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    renderPage();
    await advance(1499);

    expect(getConnections()).toHaveLength(0);

    await advance(1);

    expect(getConnections()).toHaveLength(1);

    expect(getLastConnection().textAtOpen).toBe("");
    expect(getLastConnection().madeAtOpen).toBe(0);

    release();
    await settle();

    expect(getPage().yDocument.getText("t").toString()).toBe("");
    expect(getLastConnection().options.pendingChanges.made).toBe(0);
    expect((await readCopies()).map(({ pageId }) => pageId)).toEqual([
      "previous-page",
    ]);
  });

  it("вторая страница перехватила запись живой первой и нажала Discard changes: запись первой остаётся", async () => {
    const room = createRoom();

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    const firstConnection = getLastConnection();

    act(() => {
      firstConnection.sync(room);
      firstConnection.goOffline();
    });
    typeInPage(" world");
    await waitFor(async () => {
      expect(await readCopies()).toHaveLength(1);
    });

    const [firstCopy] = await readCopies();

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(2);
    });
    act(() => {
      getLastConnection().sync(room);
      getLastConnection().fail("invalid-change");
    });
    // Первая страница узнала, что её запись перехвачена, и записала её
    // заново.
    await waitFor(async () => {
      const again = (await readCopies()).find(
        ({ pageId }) => pageId === firstCopy?.pageId,
      );

      expect(again?.revision).toBeGreaterThan(firstCopy?.revision ?? 0);
    });

    act(() => {
      screen.getAllByRole("button", { name: "Discard changes" })[0]?.click();
    });
    await waitFor(() => {
      expect(reloadPage).toHaveBeenCalledTimes(1);
    });

    const left = await readCopies();

    expect(left.map(({ pageId }) => pageId)).toEqual([firstCopy?.pageId]);
    expect(getCopyText(left[0])).toBe("Hello world");
  });
});

describe("DocumentSaveProvider: generation of the document (ADR-0017, decision 6)", () => {
  const OTHER_GENERATION = "99999999-8888-4777-8666-555555555555";
  const RESTORE_NOTICE =
    "Unsaved changes you made before this document was restored to an earlier version.";

  it("a record of another generation is not applied or counted; the page connects without it and holds it for Save as a copy and Discard", async () => {
    const room = createRoom();

    await seedCopy(
      "before-restore",
      room,
      " lost",
      undefined,
      OTHER_GENERATION,
    );

    const [before] = await readCopies();

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    const connection = getLastConnection();

    // Nothing of the old generation is in the Y.Doc the socket opens with.
    expect(connection.textAtOpen).toBe("");
    expect(connection.madeAtOpen).toBe(0);
    expect(connection.knownClientIdsAtOpen).toEqual([]);

    await waitFor(() => {
      expect(screen.getByText(RESTORE_NOTICE)).toBeVisible();
    });
    expect(getPage().abandonedCopyKind).toBe("restore");
    expect(getPage().hasAbandonedDraftCopy).toBe(true);
    expect(
      screen.getByRole("button", {
        name: "Save as a copy of changes from before the restore",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("group", { name: "Changes from before the restore" }),
    ).toBeVisible();

    act(() => {
      connection.sync(room);
    });
    // The room's state is what the page has; the record is untouched.
    expect(getPage().yDocument.getText("t").toString()).toBe("Hello");
    expect(connection.options.pendingChanges.made).toBe(0);

    const copies = await readCopies();

    expect(copies.map(({ pageId }) => pageId)).toEqual(["before-restore"]);
    expect(copies[0]?.revision).toBe(before?.revision);
    expect(copies[0]?.generation).toBe(OTHER_GENERATION);
  });

  it("Discard changes of the held record deletes it and the live page goes on, no reload", async () => {
    const room = createRoom();

    await seedCopy(
      "before-restore",
      room,
      " lost",
      undefined,
      OTHER_GENERATION,
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(RESTORE_NOTICE)).toBeVisible();
    });

    act(() => {
      getLastConnection().sync(room);
    });
    act(() => {
      screen
        .getByRole("button", {
          name: "Discard changes from before the restore",
        })
        .click();
    });

    await waitFor(() => {
      expect(screen.queryByText(RESTORE_NOTICE)).toBeNull();
    });
    expect(await readCopies()).toEqual([]);
    expect(reloadPage).not.toHaveBeenCalled();
    expect(getPage().yDocument.getText("t").toString()).toBe("Hello");
  });

  it("a record of the room's own generation and a legacy record without one are applied; only the other generation's is held", async () => {
    const room = createRoom();

    await seedCopy("same", room, " same", undefined, fake.generation);
    await seedCopy("legacy", room, " legacy");
    await seedCopy("stale", room, " stale", undefined, OTHER_GENERATION);
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    const { textAtOpen, madeAtOpen } = getLastConnection();

    expect(textAtOpen).toContain("same");
    expect(textAtOpen).toContain("legacy");
    expect(textAtOpen).not.toContain("stale");
    expect(madeAtOpen).toBe(2);
    await waitFor(() => {
      expect(screen.getByText(RESTORE_NOTICE)).toBeVisible();
    });
  });

  it("Save as a copy of the held record makes a new document from it alone, not from what the restored page shows, and opens it", async () => {
    const COPY_ID = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
    const doc = new Y.Doc();

    documentContentToYXmlFragment(
      documentContentValidationSchema.parse({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Lost title" }],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: "Lost text" }],
          },
        ],
      }),
      doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );
    await createLocalCopy({
      userId: USER.id,
      documentKey: DOCUMENT_KEY,
      pageId: "before-restore",
      base: Y.encodeStateAsUpdate(doc),
      knownClientIds: [doc.clientID],
      schemaVersion: getDocumentSchemaVersion(),
      generation: OTHER_GENERATION,
    });
    vi.mocked(documentCreateAction).mockReset();
    vi.mocked(documentCreateAction).mockResolvedValue({
      status: "success",
      data: {
        id: COPY_ID,
        version: 1,
        createdAt: "2026-11-15T00:00:00.000Z",
        updatedAt: "2026-11-15T00:00:00.000Z",
      },
      created: true,
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(RESTORE_NOTICE)).toBeVisible();
    });
    act(() => {
      getLastConnection().sync(createRoom());
    });
    act(() => {
      screen
        .getByRole("button", {
          name: "Save as a copy of changes from before the restore",
        })
        .click();
    });

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const [payload] = vi.mocked(documentCreateAction).mock.calls[0] ?? [];
    const sent = new Y.Doc();

    Y.applyUpdate(sent, decodeCollaborationState(payload?.state ?? ""));

    const json = JSON.stringify(
      yXmlFragmentToDocumentContent(
        sent.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
      ),
    );

    expect(json).toContain("Copy of Lost title");
    expect(json).toContain("Lost text");
    expect(json).not.toContain("Hello");
    router.push.mockReset();
    vi.mocked(documentCreateAction).mockReset();
  });

  it("generation-changed without a copy: says the page is updating, Reload now, and reloads by itself 1.5 s later; no Saved", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();

    expect(
      screen.getByText(
        "This document was restored to an earlier version. Updating…",
      ),
    ).toBeVisible();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getByRole("button", { name: "Reload now" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as a copy" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Discard changes" }),
    ).toBeNull();

    await advance(RESTORED_DOCUMENT_RELOAD_DELAY - 1);
    expect(reloadPage).not.toHaveBeenCalled();
    await advance(1);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("generation-changed without a copy: Reload now reloads at once, and the timer does not reload a second time", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();

    act(() => {
      screen.getByRole("button", { name: "Reload now" }).click();
    });
    expect(reloadPage).toHaveBeenCalledTimes(1);
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 2);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("generation-changed without a copy: a page that goes before the delay reloads nothing", async () => {
    useFakeTimeouts();

    await renderSynced(createRoom());
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();
    cleanup();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 2);
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("generation-changed in the tab whose own restore is being confirmed: no reload of its own, the restore's answer reloads once", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom(), "owner");
    act(() => {
      getPage().setRestoreConfirming(true);
    });
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();

    expect(
      screen.getByText("This document was restored to an earlier version."),
    ).toBeVisible();
    expect(screen.queryByText(/Updating…/)).toBeNull();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 2);
    expect(reloadPage).not.toHaveBeenCalled();

    // The restore's answer (`restored`) reloads; nothing else does.
    act(() => {
      getPage().reloadWithoutPrompt();
    });
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 2);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("generation-changed in the restoring tab whose confirmation then failed: the page reloads by itself after the delay", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom(), "owner");
    act(() => {
      getPage().setRestoreConfirming(true);
    });
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 2);
    expect(reloadPage).not.toHaveBeenCalled();

    act(() => {
      getPage().setRestoreConfirming(false);
    });
    await settle();
    expect(
      screen.getByText(
        "This document was restored to an earlier version. Updating…",
      ),
    ).toBeVisible();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("generation-changed while comment text is being typed: the message and Reload as before, no reload by itself until the text is gone", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());
    act(() => {
      getPage().setHasUnsentCommentText(true);
    });
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();

    expect(
      screen.getByText("This document was restored to an earlier version."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 4);
    expect(reloadPage).not.toHaveBeenCalled();

    act(() => {
      getPage().setHasUnsentCommentText(false);
    });
    await settle();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("generation-changed with an unacknowledged edit and no IndexedDB (no copy): the message and Reload as before, no reload by itself", async () => {
    useFakeTimeouts();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("indexedDB", undefined);
    renderPage();
    act(() => {
      getLastConnection().sync(createRoom());
    });
    typeInPage(" mine");
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();

    expect(getPage().hasLocalCopy).toBe(false);
    expect(
      screen.getByText("This document was restored to an earlier version."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reload now" })).toBeNull();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 4);
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("generation-changed: comment text typed just before the timer fires (not yet rendered) stops the reload; the message and Reload stay", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();
    expect(screen.getByRole("button", { name: "Reload now" })).toBeVisible();

    // Within one act the text's state is not rendered yet when the timer
    // fires: only the check made right before the reload sees it.
    await act(async () => {
      getPage().setHasUnsentCommentText(true);
      await vi.advanceTimersByTimeAsync(RESTORED_DOCUMENT_RELOAD_DELAY);
    });
    expect(reloadPage).not.toHaveBeenCalled();
    expect(
      screen.getByText("This document was restored to an earlier version."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
  });

  it("deleted without a copy: Reload only, as before; no reload by itself", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom());
    act(() => {
      getLastConnection().fail("deleted");
    });
    await settle();

    expect(screen.getByText("This document was deleted.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reload now" })).toBeNull();
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 4);
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("generation-changed with unconfirmed edits: Save as a copy and Discard changes, never a Reload that would send the Y.Doc on", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await renderSynced(room);
    typeInPage(" mine");
    await advance(1000);
    act(() => {
      getLastConnection().fail("generation-changed");
    });
    await settle();

    expect(
      screen.getByText("This document was restored to an earlier version."),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Save as a copy" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Discard changes" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload now" })).toBeNull();
    // The record is tagged with the generation the edits were made in.
    expect((await readCopies())[0]?.generation).toBe(fake.generation);
    // The choice is the user's: the page never reloads by itself.
    await advance(RESTORED_DOCUMENT_RELOAD_DELAY * 4);
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("update-required: Reload, and Discard changes beside a copy; no Save as a copy", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await renderSynced(room);
    typeInPage(" mine");
    await advance(1000);
    act(() => {
      getLastConnection().fail("update-required");
    });
    await settle();

    expect(
      screen.getByText("This page is out of date. Reload to get the new app."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Discard changes" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save as a copy" })).toBeNull();
  });

  it("the page's own record carries the generation the first ticket named", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await renderSynced(room);
    typeInPage(" world");
    await advance(1000);

    const [copy] = await readCopies();

    expect(copy?.generation).toBe(fake.generation);
  });
});

describe("DocumentSaveProvider: локальная копия — края", () => {
  const renderTree = (isTrashed: boolean): ReactElement => (
    <StrictMode>
      <DocumentSaveProvider
        document={DOCUMENT}
        access="editor"
        user={USER}
        isTrashed={isTrashed}
      >
        <Probe />
        <SaveStatus />
      </DocumentSaveProvider>
    </StrictMode>
  );

  it("размонтирование во время чтения копий: соединения после него нет", async () => {
    useFakeTimeouts();
    await seedCopy("previous-page", createRoom(), " world");

    let release = (): void => undefined;

    afterNextRead(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const page = renderPage();

    await settle();
    page.unmount();
    release();
    await advance(1500);

    expect(getConnections()).toHaveLength(0);
  });

  it("StrictMode и повторный запуск эффекта (Trash → Restore): копия применена один раз, made +1", async () => {
    useFakeTimeouts();

    const room = createRoom();

    await seedCopy("previous-page", room, " world");

    const page = render(renderTree(false));

    await settle();

    expect(getConnections()).toHaveLength(1);
    expect(getLastConnection().options.pendingChanges.made).toBe(1);

    page.rerender(renderTree(true));
    await settle();
    page.rerender(renderTree(false));
    await settle();

    expect(getLastConnection().options.pendingChanges.made).toBe(1);
    expect(getPage().yDocument.getText("t").toString()).toBe("Hello world");
    page.unmount();
  });

  it("ушли со страницей с неподтверждённой правкой: ack соединения sendAfterLeaving удаляет запись", async () => {
    useFakeTimeouts();

    const room = createRoom();
    const page = renderPage();

    await settle();

    const connection = getLastConnection();

    act(() => {
      connection.sync(room);
      connection.goOffline();
    });
    typeInPage(" world");
    await settle();

    expect(await readCopies()).toHaveLength(1);

    page.unmount();
    await settle();

    const leaving = getLastConnection();

    expect(leaving).not.toBe(connection);

    act(() => {
      leaving.sync(room);
      leaving.ack();
    });
    await settle();

    expect(await readCopies()).toEqual([]);
  });

  it("страница, создавшая документ, копий не читает", async () => {
    useFakeTimeouts();

    const seeded = await seedCopy("previous-page", createRoom(), " world");
    const [before] = await readCopies();

    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "success",
      data: {
        id: DOCUMENT.id,
        version: 1,
        createdAt: "2026-10-28T00:00:00.000Z",
        updatedAt: "2026-10-28T00:00:00.000Z",
      },
      created: true,
    });
    render(
      <DocumentSaveProvider
        document={null}
        access="owner"
        user={USER}
        draftId="7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
      >
        <Probe />
        <SaveStatus />
      </DocumentSaveProvider>,
    );
    // Черновик ждёт чтения своей копии (offline-resilience/02), создание —
    // записи копии перед отправкой.
    await settle();
    typeInPage("New");
    await advance(0);
    await advance(0);

    expect(getConnections()).toHaveLength(1);
    expect(getLastConnection().textAtOpen).toBe("New");

    // Запись прошлой страницы не тронута; рядом может лежать своя запись
    // черновика, перенесённая под id документа.
    const copies = await readCopies();
    const previous = copies.find(({ pageId }) => pageId === seeded.pageId);

    expect(previous?.revision).toBe(before?.revision);
    expect(
      copies.filter(({ pageId }) => pageId !== seeded.pageId),
    ).toHaveLength(copies.length - 1);
  });

  it("копия другой версии схемы не применяется и остаётся в store: соединения нет, сразу Save as a copy и Discard changes", async () => {
    const room = createRoom();

    await seedCopy("old-schema", room, " world", "older-schema");

    const [before] = await readCopies();

    renderPage();

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "Discard changes" }),
    ).toBeInTheDocument();
    expect(getConnections()).toHaveLength(0);
    expect(getPage().yDocument.getText("t").toString()).toBe("");

    const copies = await readCopies();

    expect(copies.map(({ pageId }) => pageId)).toEqual(["old-schema"]);
    expect(copies[0]?.revision).toBe(before?.revision);
  });

  it("копия прошлой схемы (до image и file) применяется, а не считается устаревшей (ADR-0022, решение 5)", async () => {
    const room = createRoom();

    await seedCopy(
      "previous-schema",
      room,
      " world",
      ACCEPTED_PREVIOUS_SCHEMA_VERSIONS[0],
    );

    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    expect(getLastConnection().textAtOpen).toBe("Hello world");
    expect(
      screen.queryByRole("button", { name: "Discard changes" }),
    ).toBeNull();
  });

  it("запись, которую Yjs не читает целиком (обрезана или ждёт чужих structs), не попадает в Y.Doc и удаляется", async () => {
    useFakeTimeouts();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const room = createRoom();
    const schemaVersion = (
      await import("@shared/index")
    ).getDocumentSchemaVersion();

    await seedCopy("good", room, " world");

    const cut = new Y.Doc();

    cut.getText("t").insert(0, "Cut ".repeat(50));

    const full = Y.encodeStateAsUpdate(cut);

    await createLocalCopy({
      userId: USER.id,
      documentKey: DOCUMENT_KEY,
      pageId: "cut",
      base: full.slice(0, full.length - 40),
      knownClientIds: [],
      schemaVersion,
    });

    const waiting = new Y.Doc();

    Y.applyUpdate(waiting, Y.encodeStateAsUpdate(room));

    const known = Y.encodeStateVector(waiting);

    waiting.getText("t").insert(5, "?");
    await createLocalCopy({
      userId: USER.id,
      documentKey: DOCUMENT_KEY,
      pageId: "waiting",
      base: Y.encodeStateAsUpdate(waiting, known),
      knownClientIds: [],
      schemaVersion,
    });

    const connection = await renderSynced(room);

    await settle();

    const document = getPage().yDocument;

    expect(connection.textAtOpen).toBe("Hello world");
    expect(connection.madeAtOpen).toBe(1);
    expect(document.store.pendingStructs).toBeNull();
    expect(document.store.pendingDs).toBeNull();

    const pageIds = (await readCopies()).map(({ pageId }) => pageId);

    expect(pageIds).toHaveLength(1);
    expect(pageIds).not.toContain("cut");
    expect(pageIds).not.toContain("waiting");
    expect(pageIds).not.toContain("good");
  });

  it("сессия браузера стала чужой (session-changed): userId уходит в соединение; запись остаётся как есть, ничего не дописывается; Reload без Discard", async () => {
    useFakeTimeouts();

    const connection = await renderSynced(createRoom());

    expect(connection.options.userId).toBe(USER.id);

    act(() => {
      connection.goOffline();
    });
    typeInPage(" world");
    await settle();

    const [before] = await readCopies();

    expect(before).toBeDefined();

    act(() => {
      connection.fail("session-changed");
    });
    typeInPage("!");
    await advance(1000);

    const [after] = await readCopies();

    expect(after?.revision).toBe(before?.revision);
    expect(after?.updates).toEqual([]);
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Discard changes" }),
    ).toBeNull();
  });
});

// Черновик /documents/new переживает перезагрузку (ADR-0014, решение 5;
// тикет offline-resilience/02): запись `draft:<id>` с ключом создания,
// флагом неуверенного создания и client id пустого черновика.
describe("DocumentSaveProvider: копия черновика", () => {
  const DRAFT_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const DRAFT_KEY = `draft:${DRAFT_ID}` as const;
  const CREATED = {
    status: "success",
    data: {
      id: DOCUMENT.id,
      version: 1,
      createdAt: "2026-10-28T00:00:00.000Z",
      updatedAt: "2026-10-28T00:00:00.000Z",
    },
  } as const;

  // Страница прошлого теста, снятая общим cleanup, повторила бы создание
  // уже в этом тесте: снимается здесь, и её запросы доходят до конца.
  afterEach(async () => {
    cleanup();
    await flushTasks();
    vi.mocked(documentCreateAction).mockReset();
  });

  const readDraftCopies = (): Promise<LocalCopy[]> => {
    return readLocalCopies({ userId: USER.id, documentKey: DRAFT_KEY });
  };

  const renderDraft = (): ReturnType<typeof render> => {
    return render(
      <DocumentSaveProvider
        document={null}
        access="owner"
        user={USER}
        draftId={DRAFT_ID}
      >
        <Probe />
        <SaveStatus />
      </DocumentSaveProvider>,
    );
  };

  // Блоки фрагмента документа: пустой черновик — заголовок и абзац.
  const getBlockTypes = (doc: Y.Doc): unknown[] => {
    const content = documentContentValidationSchema.parse(
      yXmlFragmentToDocumentContent(
        doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
      ),
    );

    return (content.content ?? []).map(({ type }) => type);
  };

  const getCreateCalls = (): (string | undefined)[] => {
    return vi
      .mocked(documentCreateAction)
      .mock.calls.map(([payload]) => payload.draftId);
  };

  // До создания соединения у черновика длинная цепочка: чтение копии,
  // запись копии перед POST, server action, setTimeout(0) провайдера.
  // Фиксированное число задач её не покрывает (ревью PR #79): тест ждёт
  // условия, гоняя задачи IndexedDB и настоящие таймеры.
  const waitUntil = async (
    check: () => boolean | Promise<boolean>,
    label: string,
  ): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (await check()) {
        return;
      }

      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
        await flushTasks();
      });
    }

    throw new Error(`Не дождались: ${label}`);
  };

  const waitForDraft = (): Promise<void> => {
    return waitUntil(() => pages.at(-1)?.isDraftReady === true, "черновик");
  };

  const waitForCreateCalls = (count: number): Promise<void> => {
    return waitUntil(
      () => getCreateCalls().length >= count,
      `${count} вызовов создания`,
    );
  };

  const waitForConnection = (): Promise<void> => {
    return waitUntil(() => getConnections().length > 0, "соединение");
  };

  const waitForText = (text: string): Promise<void> => {
    return waitUntil(() => screen.queryByText(text) !== null, text);
  };

  // Первая страница черновика: правка, создание не удалось; повтор при
  // уходе тоже.
  const leaveFailedDraft = async (): Promise<number> => {
    vi.mocked(documentCreateAction).mockResolvedValue({
      status: "error",
      message: "",
    });

    const { unmount } = renderDraft();

    await waitForDraft();
    typeInPage("Hello");
    await waitForText("Couldn't save");

    const clientId = getPage().yDocument.clientID;

    unmount();
    await waitForCreateCalls(2);
    await settle();
    vi.mocked(documentCreateAction).mockReset();
    vi.mocked(documentCreateAction).mockReturnValue(
      new Promise(() => undefined),
    );

    return clientId;
  };

  it("правка при ошибке создания пишет запись draft:<id>: base, draftKey, draftClientId; Couldn't save", async () => {
    vi.mocked(documentCreateAction).mockResolvedValue({
      status: "error",
      message: "",
    });
    renderDraft();
    await waitForDraft();

    expect(getBlockTypes(getPage().yDocument)).toEqual([
      "heading",
      "paragraph",
    ]);

    typeInPage("Hello");
    await waitForText("Couldn't save");

    const [copy] = await readDraftCopies();

    expect(copy?.draft).toEqual({
      draftKey: DRAFT_ID,
      hasUncertainCreate: true,
      draftClientId: getPage().yDocument.clientID,
    });
    expect(getCopyText(copy)).toBe("Hello");
    // Создание несёт ожидаемого пользователя страницы.
    expect(vi.mocked(documentCreateAction).mock.calls[0]?.[1]).toBe(USER.id);
  });

  it("новая страница с той же записью строит Y.Doc из неё: один заголовок, один абзац, текст на месте; создание сразу, тем же draftId", async () => {
    await leaveFailedDraft();
    renderDraft();
    await waitForCreateCalls(1);

    const page = getPage();

    expect(getBlockTypes(page.yDocument)).toEqual(["heading", "paragraph"]);
    expect(page.yDocument.getText("t").toString()).toBe("Hello");
    expect(getCreateCalls()).toEqual([DRAFT_ID]);
    expect(screen.getByText("Saving…")).toBeVisible();
  });

  it("перезагрузка во время создания: в записи hasUncertainCreate; восстановленная страница на 200 подключается, второго ключа нет", async () => {
    vi.mocked(documentCreateAction).mockReturnValue(
      new Promise(() => undefined),
    );

    const { unmount } = renderDraft();

    await waitForDraft();
    typeInPage("Hello");
    // POST уходит только после записи копии с флагом.
    await waitForCreateCalls(1);

    const [copy] = await readDraftCopies();

    expect(copy?.draft?.hasUncertainCreate).toBe(true);
    expect(getCreateCalls()).toEqual([DRAFT_ID]);

    unmount();
    vi.mocked(documentCreateAction).mockReset();
    vi.mocked(documentCreateAction).mockResolvedValue({
      ...CREATED,
      created: false,
    });
    renderDraft();
    await waitForConnection();

    expect(getCreateCalls()).toEqual([DRAFT_ID]);
    expect(getLastConnection().options.documentId).toBe(DOCUMENT.id);
    expect(getLastConnection().textAtOpen).toBe("Hello");
  });

  it("ответ 200 пришёл после ухода со страницы, новых правок нет: запись черновика остаётся", async () => {
    let answer: (
      value: Awaited<ReturnType<typeof documentCreateAction>>,
    ) => void = () => undefined;

    vi.mocked(documentCreateAction).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const { unmount } = renderDraft();

    await waitForDraft();
    typeInPage("Hello");
    await waitForCreateCalls(1);
    unmount();

    // 200 может быть документом другой вкладки с тем же ?draft=: комната
    // не спрошена, поэтому копию не трогают.
    await act(async () => {
      answer({ ...CREATED, created: false });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const copies = await readDraftCopies();

    expect(copies).toHaveLength(1);
    expect(getCopyText(copies[0])).toBe("Hello");
  });

  it("ответ 201: запись под document:<id>, под draft:<id> её нет", async () => {
    vi.mocked(documentCreateAction).mockResolvedValue({
      ...CREATED,
      created: true,
    });
    renderDraft();
    await waitForDraft();
    typeInPage("Hello");
    await waitForConnection();

    expect(getLastConnection().options.documentId).toBe(DOCUMENT.id);
    await waitUntil(
      async () => (await readCopies()).length === 1,
      "запись под document:<id>",
    );
    expect(await readDraftCopies()).toEqual([]);

    const copies = await readCopies();

    expect(copies[0]?.draft).toBeUndefined();
    expect(getCopyText(copies[0])).toBe("Hello");

    // ack комнаты снимает её, как у любого документа.
    act(() => {
      getLastConnection().sync(new Y.Doc());
      getLastConnection().ack();
    });
    await waitUntil(
      async () => (await readCopies()).length === 0,
      "запись снята после ack",
    );
  });

  it("после восстановления knownClientIds содержит draftClientId, не client id новой страницы", async () => {
    const draftClientId = await leaveFailedDraft();

    vi.mocked(documentCreateAction).mockResolvedValue({
      ...CREATED,
      created: false,
    });
    renderDraft();
    await waitForConnection();

    const known = getLastConnection().knownClientIdsAtOpen;

    expect(known).toContain(draftClientId);
    expect(known).not.toContain(getPage().yDocument.clientID);
  });

  // Ревью PR #79: 200 после неуверенного создания может быть документом
  // другой вкладки того же ?draft=. Запись остаётся под draft:<id>, пока
  // sync step 1 комнаты не покажет клиента пустого черновика.
  it("200 после неуверенного создания: запись под draft:<id>, пока комната не покажет draftClientId; затем под document:<id>", async () => {
    await leaveFailedDraft();
    vi.mocked(documentCreateAction).mockResolvedValue({
      ...CREATED,
      created: false,
    });
    renderDraft();
    await waitForConnection();
    await settle();

    expect(await readCopies()).toEqual([]);
    expect(await readDraftCopies()).toHaveLength(1);

    // Правка, которую комната ещё не подтвердила: копия нужна и дальше и
    // пишется под ключом черновика.
    typeInPage("!");
    await settle();

    expect(getCopyText((await readDraftCopies())[0])).toBe("Hello!");

    // Комната построена из этого черновика: в ней его клиент.
    const room = new Y.Doc();

    Y.applyUpdate(room, Y.encodeStateAsUpdate(getPage().yDocument));
    act(() => {
      getLastConnection().syncChecked(room);
    });
    await waitUntil(
      async () => (await readCopies()).length === 1,
      "запись перенесена под document:<id>",
    );

    expect(await readDraftCopies()).toEqual([]);
    expect(getCopyText((await readCopies())[0])).toBe("Hello!");
  });

  it("200 после неуверенного создания, комната без draftClientId: reloaded-elsewhere, текст не слит, копия остаётся под draft:<id>", async () => {
    await leaveFailedDraft();
    vi.mocked(documentCreateAction).mockResolvedValue({
      ...CREATED,
      created: false,
    });
    renderDraft();
    await waitForConnection();

    // Документ D создала другая вкладка того же ?draft=.
    const other = createRoom();

    act(() => {
      getLastConnection().syncChecked(other);
    });
    await waitForText("This document was reloaded elsewhere.");
    await settle();

    expect(getPage().yDocument.getText("t").toString()).toBe("Hello");
    expect(await readCopies()).toEqual([]);

    const [copy] = await readDraftCopies();

    expect(getCopyText(copy)).toBe("Hello");
  });

  it("запись с ключом создания не из адреса (после 200 и нового ключа): создание несёт ключ записи", async () => {
    const recordKey = "5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b";
    const previous = new Y.Doc();

    previous.getText("t").insert(0, "Hello");
    await createLocalCopy({
      userId: USER.id,
      documentKey: DRAFT_KEY,
      pageId: "previous-page",
      base: Y.encodeStateAsUpdate(previous),
      knownClientIds: [],
      schemaVersion: getDocumentSchemaVersion(),
      draft: {
        draftKey: recordKey,
        hasUncertainCreate: true,
        draftClientId: previous.clientID,
      },
    });
    renderDraft();
    await waitForCreateCalls(1);

    expect(getCreateCalls()).toEqual([recordKey]);
  });

  it("ответ 200 на запись без hasUncertainCreate: новый ключ, записан в копию до второй отправки", async () => {
    const previous = new Y.Doc();

    documentContentToYXmlFragment(
      {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 1 } },
          { type: "paragraph" },
        ],
      },
      previous.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );
    previous.getText("t").insert(0, "Hello");
    await createLocalCopy({
      userId: USER.id,
      documentKey: DRAFT_KEY,
      pageId: "previous-page",
      base: Y.encodeStateAsUpdate(previous),
      knownClientIds: [],
      schemaVersion: getDocumentSchemaVersion(),
      draft: {
        draftKey: DRAFT_ID,
        hasUncertainCreate: false,
        draftClientId: previous.clientID,
      },
    });
    vi.mocked(documentCreateAction)
      .mockResolvedValueOnce({ ...CREATED, created: false })
      .mockReturnValue(new Promise(() => undefined));
    renderDraft();
    // Второй POST уходит только после записи нового ключа в копию.
    await waitForCreateCalls(2);

    const [first, second] = getCreateCalls();

    expect(first).toBe(DRAFT_ID);
    expect(second).toBeDefined();
    expect(second).not.toBe(DRAFT_ID);

    const [copy] = await readDraftCopies();

    expect(copy?.draft).toEqual({
      draftKey: second,
      hasUncertainCreate: true,
      draftClientId: previous.clientID,
    });
    expect(getCopyText(copy)).toBe("Hello");
  });

  it("сессия стала чужой (session-changed): сообщение и Reload, запись остаётся, больше ни одного создания", async () => {
    vi.mocked(documentCreateAction).mockResolvedValue({
      status: "session-changed",
    });

    const { unmount } = renderDraft();

    await waitForDraft();
    typeInPage("Hello");
    await waitForText("You're signed in as another user now.");

    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    typeInPage(" world");
    await settle();
    unmount();
    await settle();

    expect(getCreateCalls()).toEqual([DRAFT_ID]);

    // Запись — как была при смене сессии: она пользователя страницы, и
    // после смены в неё ничего не пишется (редактор уже только для чтения).
    const [copy] = await readDraftCopies();

    expect(getCopyText(copy)).toBe("Hello");
    expect(copy?.userId).toBe(USER.id);
    // POST не уходил: флаг в записи — как до этой отправки.
    expect(copy?.draft?.hasUncertainCreate).toBe(false);
  });

  it("пользователя проверить не удалось (not-sent): Couldn't save и Retry, флаг в записи снят обратно", async () => {
    vi.mocked(documentCreateAction).mockResolvedValue({ status: "not-sent" });
    renderDraft();
    await waitForDraft();
    typeInPage("Hello");
    await waitForText("Couldn't save");

    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();

    await waitUntil(
      async () =>
        (await readDraftCopies())[0]?.draft?.hasUncertainCreate === false,
      "флаг снят",
    );
  });

  it("beforeunload черновика: пока запись в полёте — спрашивает; записана — нет", async () => {
    vi.mocked(documentCreateAction).mockReturnValue(
      new Promise(() => undefined),
    );
    renderDraft();
    await waitForDraft();
    typeInPage("Hello");

    expect(dispatchBeforeUnload()).toBe(true);

    await waitUntil(() => !dispatchBeforeUnload(), "запись копии");
  });

  // Создание без сети (ADR-0023, решение 9; тикет offline-first/06).
  describe("без сети", () => {
    const setOnline = (value: boolean): void => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("правка без сети: создание не вызывается, статус «Will be created…», запись с pendingCreate", async () => {
      setOnline(false);
      renderDraft();
      await waitForDraft();
      typeInPage("Hello");
      await waitForText("Will be created when you're back online");

      expect(documentCreateAction).not.toHaveBeenCalled();
      expect(screen.queryByText("Couldn't save")).toBeNull();

      await waitUntil(
        async () => (await readDraftCopies()).length > 0,
        "запись копии",
      );

      const [copy] = await readDraftCopies();

      expect(copy?.draft).toEqual({
        draftKey: DRAFT_ID,
        hasUncertainCreate: false,
        draftClientId: getPage().yDocument.clientID,
        pendingCreate: true,
      });
      expect(getCopyText(copy)).toBe("Hello");
      // Запись на диске: закрытие вкладки не спрашивает.
      await waitUntil(() => !dispatchBeforeUnload(), "запись копии");
    });

    it("перезагрузка без сети: черновик на месте, всё ещё ждёт, создание не вызывается", async () => {
      setOnline(false);

      const { unmount } = renderDraft();

      await waitForDraft();
      typeInPage("Hello");
      await waitForText("Will be created when you're back online");
      await waitUntil(
        async () => (await readDraftCopies()).length > 0,
        "запись копии",
      );
      unmount();
      cleanup();
      renderDraft();
      await waitForDraft();
      await waitForText("Will be created when you're back online");

      expect(getPage().yDocument.getText("t").toString()).toBe("Hello");
      expect(documentCreateAction).not.toHaveBeenCalled();
    });

    it("возврат сети создаёт документ под тем же draftId: 201 — один вызов, флаг pendingCreate снят", async () => {
      setOnline(false);
      renderDraft();
      await waitForDraft();
      typeInPage("Hello");
      await waitForText("Will be created when you're back online");

      vi.mocked(documentCreateAction).mockResolvedValue({
        ...CREATED,
        created: true,
      });
      setOnline(true);
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      await waitForCreateCalls(1);
      await waitForConnection();
      await settle();

      expect(getCreateCalls()).toEqual([DRAFT_ID]);
    });

    it("повтор с тем же draftId после потерянного ответа (200) подключается к тому же документу, второго ключа нет", async () => {
      setOnline(false);
      renderDraft();
      await waitForDraft();
      typeInPage("Hello");
      await waitForText("Will be created when you're back online");

      // Ответ первой попытки потерян: создание могло дойти до бэкенда.
      vi.mocked(documentCreateAction).mockResolvedValueOnce({
        status: "error",
        message: "",
      });
      setOnline(true);
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      await waitForText("Couldn't save");
      vi.mocked(documentCreateAction).mockResolvedValue({
        ...CREATED,
        created: false,
      });
      typeInPage("!");
      await waitForConnection();
      await settle();

      expect(getCreateCalls()).toEqual([DRAFT_ID, DRAFT_ID]);
    });

    it("страница со снятой сетью после ошибки создания ждёт сеть, а не «Couldn't save»", async () => {
      vi.mocked(documentCreateAction).mockImplementation(() => {
        setOnline(false);

        return Promise.resolve({ status: "error", message: "" });
      });
      renderDraft();
      await waitForDraft();
      typeInPage("Hello");
      await waitForText("Will be created when you're back online");

      expect(screen.queryByText("Couldn't save")).toBeNull();
    });

    it("offlineDraft: действие не вызывается даже при navigator.onLine, возврат сети перезагружает страницу", async () => {
      render(
        <DocumentSaveProvider
          document={null}
          access="owner"
          user={USER}
          draftId={DRAFT_ID}
          offlineDraft
        >
          <Probe />
          <SaveStatus />
        </DocumentSaveProvider>,
      );
      await waitForDraft();
      typeInPage("Hello");
      await waitForText("Will be created when you're back online");

      expect(documentCreateAction).not.toHaveBeenCalled();

      await waitUntil(
        async () => (await readDraftCopies()).length > 0,
        "запись копии",
      );
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      await waitUntil(
        () => vi.mocked(reloadPage).mock.calls.length > 0,
        "перезагрузка",
      );

      expect(documentCreateAction).not.toHaveBeenCalled();
    });
  });
});

// «Save as a copy» (ADR-0014, решение 6; тикет offline-resilience/03): копия
// собирается в отдельном Y.Doc из записей, проходит проверки POST /documents
// и создаётся новым документом с новым draftId; успех удаляет записи и
// открывает копию. Тесты ждут условий (waitFor), не числа задач.
describe("DocumentSaveProvider: Save as a copy", () => {
  const COPY_ID = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
  const COPY_CREATED = {
    status: "success",
    data: {
      id: COPY_ID,
      version: 1,
      createdAt: "2026-10-28T00:00:00.000Z",
      updatedAt: "2026-10-28T00:00:00.000Z",
    },
    created: true,
  } as const;

  // Без своего ответа создание копии не заканчивается.
  beforeEach(() => {
    vi.mocked(documentCreateAction).mockReset();
    vi.mocked(documentCreateAction).mockReturnValue(
      new Promise(() => undefined),
    );
  });

  afterEach(async () => {
    cleanup();
    await flushTasks();
    router.push.mockReset();
  });

  const paragraph = (text: string): unknown => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });

  // Комната с документом «Plan» и абзацем «Before» во фрагменте редактора.
  const createDocumentRoom = (): Y.Doc => {
    const room = new Y.Doc();

    documentContentToYXmlFragment(
      documentContentValidationSchema.parse({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Plan" }],
          },
          paragraph("Before"),
        ],
      }),
      room.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );

    return room;
  };

  // Запись прошлой страницы: комната и набранный без сети абзац.
  const seedTypedCopy = async (
    room: Y.Doc,
    typed: string,
    schemaVersion = getDocumentSchemaVersion(),
  ): Promise<void> => {
    const previous = new Y.Doc();

    Y.applyUpdate(previous, Y.encodeStateAsUpdate(room));
    documentContentToYXmlFragment(
      documentContentValidationSchema.parse({
        type: "doc",
        content: [paragraph(typed)],
      }),
      previous.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );

    await createLocalCopy({
      userId: USER.id,
      documentKey: DOCUMENT_KEY,
      pageId: "previous-page",
      base: Y.encodeStateAsUpdate(previous),
      knownClientIds: [room.clientID, previous.clientID],
      schemaVersion,
    });
  };

  // Текст документа, который ушёл в documentCreateAction копии.
  const getSentCopyText = (call = 0): string => {
    const payload = vi.mocked(documentCreateAction).mock.calls[call]?.[0];
    const doc = new Y.Doc();

    Y.applyUpdate(doc, decodeCollaborationState(payload?.state ?? ""));

    return JSON.stringify(
      yXmlFragmentToDocumentContent(
        doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
      ),
    );
  };

  const countOf = (text: string, part: string): number => {
    return text.split(part).length - 1;
  };

  const clickSaveAsCopy = (): void => {
    act(() => {
      screen.getByRole("button", { name: "Save as a copy" }).click();
    });
  };

  const renderUnavailable = async (): Promise<void> => {
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    // Ticket 404: комната ничего не прислала.
    act(() => {
      getLastConnection().fail("unavailable");
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });
  };

  it("после перезагрузки и unavailable копия содержит набранный абзац и текст до него; успех — записи удалены, router.push в копию", async () => {
    const room = createDocumentRoom();

    await seedTypedCopy(room, "Typed offline");
    vi.mocked(documentCreateAction).mockResolvedValueOnce(COPY_CREATED);
    await renderUnavailable();

    clickSaveAsCopy();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const text = getSentCopyText();
    const [payload, expectedUserId] =
      vi.mocked(documentCreateAction).mock.calls[0] ?? [];

    expect(text).toContain("Copy of Plan");
    expect(text).toContain("Before");
    expect(text).toContain("Typed offline");
    expect(payload?.draftId).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
    );
    expect(expectedUserId).toBe(USER.id);
    // Копия открывается, не дожидаясь удаления записей.
    await waitFor(async () => {
      expect(await readCopies()).toEqual([]);
    });
  });

  it("после reloaded-elsewhere копия содержит абзац, текст не удвоен", async () => {
    const room = createDocumentRoom();

    await seedTypedCopy(room, "Typed offline");
    vi.mocked(documentCreateAction).mockResolvedValueOnce(COPY_CREATED);
    renderPage();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    // Комната пересобрана из JSON: другие client id.
    const rebuilt = new Y.Doc();

    documentContentToYXmlFragment(
      documentContentValidationSchema.parse(
        yXmlFragmentToDocumentContent(
          room.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
        ),
      ),
      rebuilt.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );
    act(() => {
      getLastConnection().syncChecked(rebuilt);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });

    clickSaveAsCopy();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const text = getSentCopyText();

    expect(countOf(text, "Before")).toBe(1);
    expect(countOf(text, "Typed offline")).toBe(1);
    expect(countOf(text, "Plan")).toBe(1);
  });

  it("viewer с записью: Save as a copy без конечного статуса, копия содержит абзац; к Y.Doc страницы ничего не применено", async () => {
    const room = createDocumentRoom();

    await seedTypedCopy(room, "Typed offline");
    vi.mocked(documentCreateAction).mockResolvedValueOnce(COPY_CREATED);
    renderPage("viewer");

    act(() => {
      getLastConnection().sync(room);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "Discard changes" }),
    ).toBeInTheDocument();

    clickSaveAsCopy();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });
    expect(getSentCopyText()).toContain("Typed offline");
    expect(
      JSON.stringify(
        yXmlFragmentToDocumentContent(
          getPage().yDocument.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
        ),
      ),
    ).not.toContain("Typed offline");
    expect(getLastConnection().options.pendingChanges.made).toBe(0);
  });

  it.each(["invalid", "too-large"] as const)(
    "ответ %s на копию — «This copy can't be saved.» и только Discard changes, записи на месте",
    async (status) => {
      const room = createDocumentRoom();

      await seedTypedCopy(room, "Typed offline");
      vi.mocked(documentCreateAction).mockResolvedValueOnce({ status });
      await renderUnavailable();

      clickSaveAsCopy();

      await waitFor(() => {
        expect(screen.getByRole("alert")).toHaveTextContent(
          "This copy can't be saved.",
        );
      });
      expect(
        screen.getByRole("button", { name: "Discard changes" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Save as a copy" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
      expect(router.push).not.toHaveBeenCalled();
      expect(await readCopies()).toHaveLength(1);
    },
  );

  it("копию не принимает локальная проверка — «This copy can't be saved.», запроса нет", async () => {
    const room = createDocumentRoom();
    const previous = new Y.Doc();

    Y.applyUpdate(previous, Y.encodeStateAsUpdate(room));
    previous
      .getXmlFragment(COLLABORATION_FRAGMENT_NAME)
      .insert(0, [new Y.XmlElement("unknownBlock")]);
    await createLocalCopy({
      userId: USER.id,
      documentKey: DOCUMENT_KEY,
      pageId: "previous-page",
      base: Y.encodeStateAsUpdate(previous),
      knownClientIds: [room.clientID],
      schemaVersion: getDocumentSchemaVersion(),
    });
    await renderUnavailable();

    clickSaveAsCopy();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This copy can't be saved.",
      );
    });
    expect(documentCreateAction).not.toHaveBeenCalled();
    expect(await readCopies()).toHaveLength(1);
  });

  it("сеть упала на создании копии — «Couldn't save the copy», повтор той же кнопкой с тем же draftId", async () => {
    const room = createDocumentRoom();

    await seedTypedCopy(room, "Typed offline");
    vi.mocked(documentCreateAction)
      .mockResolvedValueOnce({ status: "error", message: "" })
      .mockResolvedValueOnce(COPY_CREATED);
    await renderUnavailable();

    clickSaveAsCopy();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Couldn't save the copy",
      );
    });
    expect(await readCopies()).toHaveLength(1);

    clickSaveAsCopy();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const draftIds = vi
      .mocked(documentCreateAction)
      .mock.calls.map(([payload]) => payload.draftId);

    expect(draftIds).toHaveLength(2);
    expect(draftIds[1]).toBe(draftIds[0]);
  });

  it("второе нажатие, пока копия создаётся, второго запроса не шлёт", async () => {
    const room = createDocumentRoom();

    await seedTypedCopy(room, "Typed offline");
    await renderUnavailable();

    // Два вызова в одном act: второй застаёт первый, ещё не дошедший до
    // запроса.
    act(() => {
      getPage().saveAsCopy();
      getPage().saveAsCopy();
    });

    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("button", { name: "Save as a copy" })).toBeNull();
    expect(screen.getByText("Saving a copy…")).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });
    expect(documentCreateAction).toHaveBeenCalledTimes(1);
  });

  // Таблица ADR-0014, решение 6, и «Уточнение 2026-10-27» (Reload там, где
  // копия ждёт: schema-mismatch, trashed у владельца); session-changed —
  // только Reload: копия другого пользователя.
  it.each([
    ["reloaded-elsewhere", "editor", true, false, true],
    ["trashed", "owner", true, true, true],
    ["trashed", "editor", true, false, true],
    ["deleted", "editor", true, false, true],
    ["unavailable", "editor", true, false, true],
    ["access-revoked", "editor", true, false, true],
    ["access-changed", "editor", true, false, true],
    ["schema-mismatch", "editor", true, true, true],
    ["invalid-change", "editor", true, false, true],
    ["too-large", "editor", true, false, true],
    ["rate-limited", "editor", false, true, true],
    ["protocol-conflict", "editor", false, true, true],
    ["cannot-open", "editor", false, true, true],
    ["closed", "editor", false, true, true],
    ["content-error", "editor", false, true, true],
    ["session-changed", "editor", false, true, false],
  ] as const)(
    "копия и конечный статус %s (%s): Save as a copy — %s; Reload — %s; Discard changes — %s",
    async (status, access, hasSaveAsCopy, hasReload, hasDiscard) => {
      await seedTypedCopy(createDocumentRoom(), "Typed offline");
      renderPage(access);
      await waitFor(() => {
        expect(getConnections()).toHaveLength(1);
      });
      act(() => {
        getLastConnection().fail(status);
      });

      await waitFor(() => {
        expect(getPage().hasLocalCopy).toBe(true);
      });
      expect(
        screen.queryByRole("button", { name: "Discard changes" }) !== null,
      ).toBe(hasDiscard);
      expect(
        screen.queryByRole("button", { name: "Save as a copy" }) !== null,
      ).toBe(hasSaveAsCopy);
      expect(screen.queryByRole("button", { name: "Reload" }) !== null).toBe(
        hasReload,
      );
    },
  );

  it("документ в корзине с копией: баннер предлагает Save as a copy, соединения нет, копия не применена", async () => {
    await seedTypedCopy(createDocumentRoom(), "Typed offline");
    vi.mocked(documentCreateAction).mockResolvedValueOnce(COPY_CREATED);
    render(
      <DocumentSaveProvider
        document={DOCUMENT}
        access="owner"
        user={USER}
        isTrashed
      >
        <Probe />
        <TrashedDocumentBanner
          documentId={DOCUMENT.id}
          title="Plan"
          deletionLabel="18 Nov"
        />
      </DocumentSaveProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });
    expect(getConnections()).toHaveLength(0);
    expect(
      getPage().yDocument.getXmlFragment(COLLABORATION_FRAGMENT_NAME).length,
    ).toBe(0);

    clickSaveAsCopy();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });
    expect(getSentCopyText()).toContain("Typed offline");
    // Копия открывается, не дожидаясь удаления записей.
    await waitFor(async () => {
      expect(await readCopies()).toEqual([]);
    });
  });

  const renderTrashBanner = async (): Promise<void> => {
    await seedTypedCopy(createDocumentRoom(), "Typed offline");
    render(
      <DocumentSaveProvider
        document={DOCUMENT}
        access="owner"
        user={USER}
        isTrashed
      >
        <Probe />
        <TrashedDocumentBanner
          documentId={DOCUMENT.id}
          title="Plan"
          deletionLabel="18 Nov"
        />
      </DocumentSaveProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });
  };

  const clickButton = (name: string): void => {
    act(() => {
      screen.getByRole("button", { name }).click();
    });
  };

  it("баннер корзины: пока копия сохраняется, Restore и Delete forever aria-disabled и нажатие на них ничего не делает", async () => {
    vi.mocked(documentsRestoreAction).mockReset();
    await renderTrashBanner();
    expect(screen.getByRole("button", { name: "Restore" })).not.toHaveAttribute(
      "aria-disabled",
    );

    clickSaveAsCopy();

    await waitFor(() => {
      expect(documentCreateAction).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole("button", { name: "Restore" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Delete forever" }),
    ).toHaveAttribute("aria-disabled", "true");

    clickButton("Restore");
    clickButton("Delete forever");
    await flushTasks();

    expect(documentsRestoreAction).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("баннер корзины: после ответа error Restore и Delete forever снова доступны", async () => {
    vi.mocked(documentsRestoreAction).mockReset();
    vi.mocked(documentCreateAction).mockResolvedValueOnce({
      status: "error",
      message: "",
    });
    await renderTrashBanner();

    clickSaveAsCopy();

    await waitFor(() => {
      expect(getPage().copyStatus).toBe("error");
    });
    expect(screen.getByRole("button", { name: "Restore" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(
      screen.getByRole("button", { name: "Delete forever" }),
    ).not.toHaveAttribute("aria-disabled");

    vi.mocked(documentsRestoreAction).mockReturnValueOnce(
      new Promise(() => undefined),
    );
    clickButton("Restore");

    expect(documentsRestoreAction).toHaveBeenCalledTimes(1);
  });

  it("баннер корзины: пока Restore идёт, Save as a copy aria-disabled и нажатие на него ничего не делает", async () => {
    vi.mocked(documentsRestoreAction).mockReset();
    vi.mocked(documentsRestoreAction).mockReturnValueOnce(
      new Promise(() => undefined),
    );
    await renderTrashBanner();

    clickButton("Restore");

    expect(documentsRestoreAction).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toHaveAttribute("aria-disabled", "true");
    });

    clickSaveAsCopy();
    await flushTasks();

    expect(documentCreateAction).not.toHaveBeenCalled();
  });

  it("баннер корзины: после успешного Restore Save as a copy заблокирован до размонтирования", async () => {
    vi.mocked(documentsRestoreAction).mockReset();
    vi.mocked(documentsRestoreAction).mockResolvedValueOnce({
      status: "success",
    });
    await renderTrashBanner();

    clickButton("Restore");

    // Ответ пришёл, а страница ещё не перерисована router.refresh():
    // провайдер ещё в корзине, баннер на месте.
    await waitFor(() => {
      expect(documentsRestoreAction).toHaveBeenCalledTimes(1);
    });
    await flushTasks();
    expect(
      screen.getByRole("button", { name: "Save as a copy" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Restore" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    clickSaveAsCopy();
    await flushTasks();

    expect(documentCreateAction).not.toHaveBeenCalled();
  });
});

// Sign out в другой вкладке или в этой (тикет offline-resilience/04,
// ADR-0014, решение 7): сообщение `signed-out` с userId страницы — она
// стирает свою запись и больше ничего не пишет; страница другого
// пользователя пишет дальше.
describe("DocumentSaveProvider: Sign out", () => {
  const OTHER_USER = { id: "other-user-id", name: "Grace Hopper" };

  const SIGNED_OUT_MESSAGE = "You signed out in another tab.";

  const postSignedOut = (userId: string): void => {
    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId });
    otherTab.close();
  };

  type Page = ReturnType<typeof useDocumentSave>;

  const createProbe = (sink: Page[]): FC => {
    const PageProbe: FC = () => {
      sink.push(useDocumentSave());

      return null;
    };

    return PageProbe;
  };

  const typeInto = (sink: Page[], text: string): void => {
    act(() => {
      const yText = sink.at(-1)?.yDocument.getText("t");

      yText?.insert(yText.length, text);
    });
  };

  const readUserCopies = (userId: string): Promise<LocalCopy[]> => {
    return readLocalCopies({ userId, documentKey: DOCUMENT_KEY });
  };

  const getCopyTexts = async (userId: string): Promise<string[]> => {
    return (await readUserCopies(userId)).map((copy) => getCopyText(copy));
  };

  it("две страницы этого пользователя и одна другого: signed-out из другой вкладки стирает записи этого, дальше они ничего не пишут; другой пишет дальше", async () => {
    const room = createRoom();
    const first: Page[] = [];
    const second: Page[] = [];
    const other: Page[] = [];
    const FirstProbe = createProbe(first);
    const SecondProbe = createProbe(second);
    const OtherProbe = createProbe(other);

    render(
      <>
        <DocumentSaveProvider document={DOCUMENT} access="editor" user={USER}>
          <FirstProbe />
        </DocumentSaveProvider>
        <DocumentSaveProvider document={DOCUMENT} access="editor" user={USER}>
          <SecondProbe />
        </DocumentSaveProvider>
        <DocumentSaveProvider
          document={DOCUMENT}
          access="editor"
          user={OTHER_USER}
        >
          <OtherProbe />
        </DocumentSaveProvider>
      </>,
    );
    await waitFor(() => {
      expect(getConnections()).toHaveLength(3);
    });

    for (const connection of getConnections()) {
      act(() => {
        connection.sync(room);
        connection.goOffline();
      });
    }

    typeInto(first, " one");
    typeInto(second, " two");
    typeInto(other, " three");
    await waitFor(async () => {
      expect((await getCopyTexts(USER.id)).sort()).toEqual([
        "Hello one",
        "Hello two",
      ]);
      expect(await getCopyTexts(OTHER_USER.id)).toEqual(["Hello three"]);
    });

    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    await waitFor(async () => {
      expect(await readUserCopies(USER.id)).toEqual([]);
    });
    otherTab.close();

    expect(first.at(-1)?.hasLocalCopy).toBe(false);
    expect(second.at(-1)?.hasLocalCopy).toBe(false);
    expect(other.at(-1)?.hasLocalCopy).toBe(true);

    typeInto(first, "!");
    typeInto(second, "!");
    typeInto(other, "!");
    // Дописывание страницы другого пользователя, сделанное после правок
    // этих страниц, закоммичено: их записи так и не появились.
    await waitFor(async () => {
      expect(await getCopyTexts(OTHER_USER.id)).toEqual(["Hello three!"]);
    });

    expect(await readUserCopies(USER.id)).toEqual([]);
    expect(first.at(-1)?.hasLocalCopy).toBe(false);
  });

  it("signed-out с чужим userId — запись страницы на месте, правки пишутся дальше", async () => {
    const connection = await renderSynced(createRoom());

    act(() => {
      connection.goOffline();
    });
    typeInPage(" world");
    await waitFor(async () => {
      expect((await readCopies()).map((copy) => getCopyText(copy))).toEqual([
        "Hello world",
      ]);
    });

    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId: OTHER_USER.id });
    typeInPage("!");
    await waitFor(async () => {
      expect((await readCopies()).map((copy) => getCopyText(copy))).toEqual([
        "Hello world!",
      ]);
    });
    otherTab.close();

    expect(getPage().hasLocalCopy).toBe(true);
  });

  it("viewer, который держит запись (keep): signed-out его пользователя — копии у страницы больше нет", async () => {
    const room = createRoom();

    await seedCopy("previous-page", room, " world");
    renderPage("viewer");
    await waitFor(() => {
      expect(getPage().hasLocalCopy).toBe(true);
    });

    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    await waitFor(() => {
      expect(getPage().hasLocalCopy).toBe(false);
    });
    otherTab.close();

    // Ревью PR #84: страница не крутится в Offline, а останавливается.
    expect(getPage().collaboration?.status).toBe("signed-out");
    expect(screen.getByRole("alert")).toHaveTextContent(SIGNED_OUT_MESSAGE);
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });

  // Ревью PR #84: писатель, остановленный Sign out, больше не пишет, и
  // страница говорит почему, вместо бесконечного Offline.
  it("документ: signed-out — окончательный статус, «You signed out in another tab.» и только Reload; соединение остановлено, правки не пишутся, закрытие вкладки не спрашивает", async () => {
    const connection = await renderSynced(createRoom());

    act(() => {
      connection.goOffline();
    });
    typeInPage(" world");
    await waitFor(async () => {
      expect((await readCopies()).map((copy) => getCopyText(copy))).toEqual([
        "Hello world",
      ]);
    });

    postSignedOut(USER.id);
    await waitFor(() => {
      expect(getPage().collaboration?.status).toBe("signed-out");
    });

    expect(connection.fail).toHaveBeenCalledWith("signed-out");
    expect(screen.getByRole("alert")).toHaveTextContent(SIGNED_OUT_MESSAGE);
    expect(
      screen.queryByRole("button", { name: "Save as a copy" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Discard changes" }),
    ).not.toBeInTheDocument();
    expect(dispatchBeforeUnload()).toBe(false);

    typeInPage("!");
    await settle();

    expect(await readCopies()).toEqual([]);
    expect(getConnections()).toHaveLength(1);

    act(() => {
      screen.getByRole("button", { name: "Reload" }).click();
    });

    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("черновик: signed-out — «You signed out in another tab.» и Reload; правка ничего не создаёт и не пишет", async () => {
    const draftId = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d";

    vi.mocked(documentCreateAction).mockReset();
    render(
      <DocumentSaveProvider
        document={null}
        access="owner"
        user={USER}
        draftId={draftId}
      >
        <Probe />
        <SaveStatus />
      </DocumentSaveProvider>,
    );
    await waitFor(() => {
      expect(getPage().isDraftReady).toBe(true);
    });

    postSignedOut(USER.id);
    await waitFor(() => {
      expect(getPage().draftStatus).toBe("signed-out");
    });

    expect(screen.getByRole("alert")).toHaveTextContent(SIGNED_OUT_MESSAGE);
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();

    typeInPage("Hello");
    await settle();

    expect(documentCreateAction).not.toHaveBeenCalled();
    expect(
      await readLocalCopies({
        userId: USER.id,
        documentKey: `draft:${draftId}`,
      }),
    ).toEqual([]);
    expect(getConnections()).toHaveLength(0);
  });

  it("документ в корзине: signed-out — баннер говорит «You signed out in another tab.» и предлагает только Reload", async () => {
    render(
      <DocumentSaveProvider
        document={DOCUMENT}
        access="owner"
        user={USER}
        isTrashed
      >
        <Probe />
        <TrashedDocumentBanner
          documentId={DOCUMENT.id}
          title="Plan"
          deletionLabel="18 Nov"
        />
      </DocumentSaveProvider>,
    );
    await settle();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();

    postSignedOut(USER.id);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(SIGNED_OUT_MESSAGE);
    });

    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Reload"]);
    expect(getConnections()).toHaveLength(0);
  });
});

describe("DocumentSaveProvider: брошенные копии черновика", () => {
  const DRAFT_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const DRAFT_KEY = `draft:${DRAFT_ID}` as const;
  const COPY_ID = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
  const COPY_CREATED = {
    status: "success",
    data: {
      id: COPY_ID,
      version: 1,
      createdAt: "2026-11-02T00:00:00.000Z",
      updatedAt: "2026-11-02T00:00:00.000Z",
    },
    created: true,
  } as const;
  // The abandoned pair is named apart from the page's own copy's buttons,
  // which say "Save as a copy" and "Discard changes" (ConnectionStatus).
  const SAVE_NAME = "Save as a copy of changes from another tab";
  const DISCARD_NAME = "Discard changes from another tab";
  const NOTICE =
    "Unsaved changes from another tab or an earlier version of this draft.";
  const UUID_PATTERN =
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

  type CreatePayload = Parameters<typeof documentCreateAction>[0];

  // Создание самого черновика (его ключ) не заканчивается; копия получает
  // свой ответ.
  const answerCopyWith = (
    answer: (payload: CreatePayload) => ReturnType<typeof documentCreateAction>,
  ): void => {
    vi.mocked(documentCreateAction).mockImplementation((payload) => {
      return payload.draftId === DRAFT_ID
        ? new Promise(() => undefined)
        : answer(payload);
    });
  };

  beforeEach(() => {
    vi.mocked(documentCreateAction).mockReset();
    answerCopyWith(() => Promise.resolve(COPY_CREATED));
  });

  afterEach(async () => {
    cleanup();
    await waitFor(() => {
      expect(document.body).toBeInTheDocument();
    });
    vi.mocked(documentCreateAction).mockReset();
    router.push.mockReset();
  });

  const heading = (text: string): unknown => ({
    type: "heading",
    attrs: { level: 1 },
    content: [{ type: "text", text }],
  });

  const paragraph = (text: string): unknown => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });

  // Запись другой вкладки того же `?draft=`: заголовок и абзац с текстом.
  // `updatedAt` задаёт порядок «самой новой».
  const seedDraft = async (
    pageId: string,
    text: string,
    options: {
      updatedAt: number;
      schemaVersion?: string;
      // A record without the draft's fields.
      isPlain?: boolean;
    },
  ): Promise<LocalCopyKey> => {
    const doc = new Y.Doc();

    documentContentToYXmlFragment(
      documentContentValidationSchema.parse({
        type: "doc",
        content: [heading(`Title of ${text}`), paragraph(text)],
      }),
      doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
    );

    const key = { userId: USER.id, documentKey: DRAFT_KEY, pageId };
    const now = vi.spyOn(Date, "now").mockReturnValue(options.updatedAt);

    try {
      await createLocalCopy({
        ...key,
        base: Y.encodeStateAsUpdate(doc),
        knownClientIds: [doc.clientID],
        schemaVersion: options.schemaVersion ?? getDocumentSchemaVersion(),
        ...(options.isPlain === true
          ? {}
          : {
              draft: {
                draftKey: DRAFT_ID,
                hasUncertainCreate: true,
                draftClientId: doc.clientID,
              },
            }),
      });
    } finally {
      now.mockRestore();
    }

    return key;
  };

  const seedBrokenDraft = async (
    pageId: string,
    updatedAt = 1,
  ): Promise<void> => {
    const now = vi.spyOn(Date, "now").mockReturnValue(updatedAt);

    try {
      await createLocalCopy({
        userId: USER.id,
        documentKey: DRAFT_KEY,
        pageId,
        base: new Uint8Array([7, 7, 7, 7, 7, 7]),
        knownClientIds: [1],
        schemaVersion: getDocumentSchemaVersion(),
        draft: {
          draftKey: DRAFT_ID,
          hasUncertainCreate: true,
          draftClientId: 1,
        },
      });
    } finally {
      now.mockRestore();
    }
  };

  // The page ids the abandoned records' writer was handed (keep): the
  // restored record is never among them.
  const getHeldPageIds = (): string[] => {
    const held = writerSpy.writers
      .flatMap(({ calls }) => calls)
      .filter(({ name }) => name === "keep")
      .flatMap(({ args }) => args[0] as LocalCopy[]);

    return held.map(({ pageId }) => pageId).sort();
  };

  const readDraftCopies = (): Promise<LocalCopy[]> => {
    return readLocalCopies({ userId: USER.id, documentKey: DRAFT_KEY });
  };

  const getPageIds = async (): Promise<string[]> => {
    return (await readDraftCopies()).map(({ pageId }) => pageId).sort();
  };

  const getFragmentJson = (doc: Y.Doc): string => {
    return JSON.stringify(
      yXmlFragmentToDocumentContent(
        doc.getXmlFragment(COLLABORATION_FRAGMENT_NAME),
      ),
    );
  };

  const getRecordJson = (copy: LocalCopy): string => {
    const doc = new Y.Doc();

    Y.applyUpdate(doc, Y.mergeUpdates([copy.base, ...copy.updates]));

    return getFragmentJson(doc);
  };

  const getSentJson = (payload: CreatePayload | undefined): string => {
    const doc = new Y.Doc();

    Y.applyUpdate(doc, decodeCollaborationState(payload?.state ?? ""));

    return getFragmentJson(doc);
  };

  const getCreateCalls = (): CreatePayload[] => {
    return vi
      .mocked(documentCreateAction)
      .mock.calls.map(([payload]) => payload);
  };

  const renderDraft = (): ReturnType<typeof render> => {
    return render(
      <DocumentSaveProvider
        document={null}
        access="owner"
        user={USER}
        draftId={DRAFT_ID}
      >
        <Probe />
        <SaveStatus />
      </DocumentSaveProvider>,
    );
  };

  const waitForChoice = async (): Promise<void> => {
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: SAVE_NAME }),
      ).toBeInTheDocument();
    });
  };

  const click = (name: string): void => {
    act(() => {
      screen.getByRole("button", { name }).click();
    });
  };

  const getButtonNames = (): (null | string)[] => {
    return screen.queryAllByRole("button").map((button) => button.textContent);
  };

  it("две записи одного draft:<id>: восстановлена самая новая, вторая не применена; Save as a copy делает копию из второй, без текста первой, затем router.push; запись страницы остаётся", async () => {
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitForChoice();

    expect(screen.getByText(NOTICE)).toBeVisible();
    expect(getButtonNames()).toEqual(["Save as a copy", "Discard changes"]);
    // Только брошенная запись; восстановленная в писатель не передана.
    expect(getHeldPageIds()).toEqual(["tab-old"]);

    // Страница восстановила новую; брошенная не применена и не ушла в POST.
    const page = getPage();

    expect(getFragmentJson(page.yDocument)).toContain("Beta text");
    expect(getFragmentJson(page.yDocument)).not.toContain("Alpha text");
    expect(page.hasAbandonedDraftCopy).toBe(true);
    await waitFor(() => {
      expect(getCreateCalls()).toHaveLength(1);
    });
    expect(getCreateCalls()[0]?.draftId).toBe(DRAFT_ID);
    expect(getSentJson(getCreateCalls()[0])).toContain("Beta text");
    expect(getSentJson(getCreateCalls()[0])).not.toContain("Alpha text");

    click(SAVE_NAME);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const [, copyCall] = getCreateCalls();
    const sent = getSentJson(copyCall);

    expect(sent).toContain("Copy of Title of Alpha text");
    expect(sent).toContain("Alpha text");
    expect(sent).not.toContain("Beta text");
    // Свой ключ копии: не ключ черновика, и валидный UUID.
    expect(copyCall?.draftId).toMatch(UUID_PATTERN);
    expect(copyCall?.draftId).not.toBe(DRAFT_ID);
    expect(vi.mocked(documentCreateAction).mock.calls[1]?.[1]).toBe(USER.id);

    // Остаётся одна запись — своя у страницы, с текстом восстановленной.
    await waitFor(async () => {
      const left = await readDraftCopies();

      expect(left).toHaveLength(1);
      expect(left[0]?.pageId).not.toBe("tab-old");
      expect(left[0]?.pageId).not.toBe("tab-new");
      expect(getRecordJson(left[0] as LocalCopy)).toContain("Beta text");
    });
  });

  it("запись другой версии схемы: черновик строится пустым, предложены Save as a copy и Discard changes; Discard удаляет только эту запись, страница не перезагружается", async () => {
    await seedDraft("tab-old-version", "Gamma text", {
      updatedAt: 1000,
      schemaVersion: "an-earlier-version",
    });
    renderDraft();
    await waitFor(() => {
      expect(getPage().isDraftReady).toBe(true);
    });
    await waitForChoice();

    expect(getHeldPageIds()).toEqual(["tab-old-version"]);
    // Пустой черновик: заголовок и абзац без текста; создания нет.
    expect(getFragmentJson(getPage().yDocument)).not.toContain("Gamma text");
    expect(getFragmentJson(getPage().yDocument)).toContain("heading");
    expect(documentCreateAction).not.toHaveBeenCalled();
    expect(getButtonNames()).toEqual(["Save as a copy", "Discard changes"]);

    click(DISCARD_NAME);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: DISCARD_NAME })).toBeNull();
    });
    expect(await getPageIds()).toEqual([]);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("Discard при восстановленной записи и записи другой версии: удалена только вторая, запись страницы с её текстом остаётся", async () => {
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    await seedDraft("tab-old-version", "Gamma text", {
      updatedAt: 3000,
      schemaVersion: "an-earlier-version",
    });
    renderDraft();
    await waitForChoice();
    expect(getHeldPageIds()).toEqual(["tab-old-version"]);
    // Запись страницы записана (перехват новой), прочитанная удалена.
    await waitFor(async () => {
      expect(await getPageIds()).toHaveLength(2);
      expect(await getPageIds()).not.toContain("tab-new");
    });

    click(DISCARD_NAME);

    await waitFor(async () => {
      expect(await getPageIds()).toHaveLength(1);
    });

    const [own] = await readDraftCopies();

    expect(own?.pageId).not.toBe("tab-old-version");
    expect(getRecordJson(own as LocalCopy)).toContain("Beta text");
    expect(getFragmentJson(getPage().yDocument)).toContain("Beta text");
  });

  it("битая запись: удалена, как сегодня, выбора нет", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await seedBrokenDraft("tab-broken");
    renderDraft();
    await waitFor(() => {
      expect(getPage().isDraftReady).toBe(true);
    });
    await waitFor(async () => {
      expect(await getPageIds()).toEqual([]);
    });

    expect(getPage().hasAbandonedDraftCopy).toBe(false);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByRole("button", { name: SAVE_NAME })).toBeNull();
    expect(screen.queryByRole("button", { name: DISCARD_NAME })).toBeNull();
  });

  it("записей других вкладок нет: выбора нет, а у восстановленной записи он не появляется", async () => {
    await seedDraft("tab-only", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitFor(() => {
      expect(getCreateCalls()).toHaveLength(1);
    });
    await waitFor(async () => {
      expect(await getPageIds()).toHaveLength(1);
    });

    expect(getPage().hasAbandonedDraftCopy).toBe(false);
    expect(screen.queryByRole("button", { name: SAVE_NAME })).toBeNull();
  });

  it("invalid на копию: «This copy can't be saved.» и только Discard changes, записи на месте", async () => {
    answerCopyWith(() => Promise.resolve({ status: "invalid" }));
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitForChoice();

    click(SAVE_NAME);

    await waitFor(() => {
      expect(screen.getByText("This copy can't be saved.")).toBeVisible();
    });
    expect(getButtonNames()).toEqual(["Discard changes"]);
    expect(router.push).not.toHaveBeenCalled();
    expect(await getPageIds()).toContain("tab-old");

    click(DISCARD_NAME);

    await waitFor(async () => {
      expect(await getPageIds()).not.toContain("tab-old");
    });
  });

  it("error на копию: «Couldn't save the copy», повтор той же кнопкой с тем же draftId копии", async () => {
    let attempts = 0;

    answerCopyWith(() => {
      attempts += 1;

      return Promise.resolve(
        attempts === 1 ? { status: "error", message: "" } : COPY_CREATED,
      );
    });
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitForChoice();

    click(SAVE_NAME);

    await waitFor(() => {
      expect(screen.getByText("Couldn't save the copy")).toBeVisible();
    });
    expect(getButtonNames()).toEqual(["Save as a copy", "Discard changes"]);
    expect(await getPageIds()).toContain("tab-old");

    click(SAVE_NAME);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const copyCalls = getCreateCalls().filter(
      ({ draftId }) => draftId !== DRAFT_ID,
    );

    expect(copyCalls).toHaveLength(2);
    expect(copyCalls[1]?.draftId).toBe(copyCalls[0]?.draftId);
  });

  it("session-changed на копию: «You're signed in as another user now.» и только Reload", async () => {
    answerCopyWith(() => Promise.resolve({ status: "session-changed" }));
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitForChoice();

    click(SAVE_NAME);

    await waitFor(() => {
      expect(
        screen.getByText("You're signed in as another user now."),
      ).toBeVisible();
    });
    expect(getButtonNames()).toEqual(["Reload"]);
    expect(await getPageIds()).toContain("tab-old");
  });

  it("уход со страницы, пока копия создаётся: записи удалены, router.push не вызван", async () => {
    let finish: (() => void) | null = null;

    answerCopyWith(
      () =>
        new Promise((resolve) => {
          finish = (): void => {
            resolve(COPY_CREATED);
          };
        }),
    );
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });

    const { unmount } = renderDraft();

    await waitForChoice();
    click(SAVE_NAME);
    await waitFor(() => {
      expect(screen.getByText("Saving a copy…")).toBeVisible();
    });
    // Пока копия создаётся, кнопок нет.
    expect(getButtonNames()).toEqual([]);

    unmount();
    await waitFor(() => {
      expect(finish).not.toBeNull();
    });
    (finish as unknown as () => void)();

    await waitFor(async () => {
      expect(await getPageIds()).not.toContain("tab-old");
    });
    expect(router.push).not.toHaveBeenCalled();
  });

  it("живая вкладка записала в брошенную запись после чтения: Discard её не удаляет", async () => {
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });

    const live = await seedDraft("tab-live", "Alpha text", {
      updatedAt: 1000,
      schemaVersion: "an-earlier-version",
    });

    afterNextRead(async () => {
      await appendLocalUpdates({
        key: live,
        updates: [],
        knownClientIds: [1, 2, 3],
      });
    });
    renderDraft();
    await waitForChoice();

    click(DISCARD_NAME);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: DISCARD_NAME })).toBeNull();
    });
    expect(await getPageIds()).toContain("tab-live");
  });

  it("живая вкладка записала в брошенную запись после чтения: Save as a copy не берёт её, выбор исчезает, запроса нет", async () => {
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });

    const live = await seedDraft("tab-live", "Alpha text", {
      updatedAt: 1000,
    });

    afterNextRead(async () => {
      await appendLocalUpdates({
        key: live,
        updates: [],
        knownClientIds: [1, 2, 3],
      });
    });
    renderDraft();
    await waitForChoice();

    click(SAVE_NAME);

    await waitFor(() => {
      expect(screen.queryByText(NOTICE)).toBeNull();
    });
    expect(
      getCreateCalls().filter(({ draftId }) => draftId !== DRAFT_ID),
    ).toEqual([]);
    expect(router.push).not.toHaveBeenCalled();
    expect(await getPageIds()).toContain("tab-live");
  });

  it("после создания черновика выбор остаётся: документ создан (201), соединение есть, кнопки на месте", async () => {
    vi.mocked(documentCreateAction).mockImplementation((payload) =>
      Promise.resolve(
        payload.draftId === DRAFT_ID
          ? { ...COPY_CREATED, data: { ...COPY_CREATED.data, id: DOCUMENT.id } }
          : COPY_CREATED,
      ),
    );
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });

    expect(getPage().collaboration).not.toBeNull();
    expect(getButtonNames()).toEqual(["Save as a copy", "Discard changes"]);
  });

  it("Sign out в другой вкладке: выбора нет, остаётся Reload", async () => {
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitForChoice();

    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    otherTab.close();

    await waitFor(() => {
      expect(getPage().draftStatus).toBe("signed-out");
    });
    expect(getButtonNames()).toEqual(["Reload"]);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("кнопки брошенной копии и кнопки копии самой страницы названы по-разному и стоят в группах с именами", async () => {
    vi.mocked(documentCreateAction).mockImplementation((payload) =>
      Promise.resolve(
        payload.draftId === DRAFT_ID
          ? { ...COPY_CREATED, data: { ...COPY_CREATED.data, id: DOCUMENT.id } }
          : COPY_CREATED,
      ),
    );
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    // Комната пересобрана: у страницы свой конечный статус с её копией.
    act(() => {
      getLastConnection().fail("reloaded-elsewhere");
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Save as a copy" }),
      ).toBeInTheDocument();
    });

    const names = screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);

    expect(names).toEqual([
      "Save as a copy",
      "Discard changes",
      SAVE_NAME,
      DISCARD_NAME,
    ]);
    expect(new Set(names).size).toBe(names.length);

    const own = screen.getByRole("group", { name: "Changes of this page" });
    const other = screen.getByRole("group", {
      name: "Changes from another tab",
    });

    expect(own).toContainElement(
      screen.getByRole("button", { name: "Save as a copy" }),
    );
    expect(other).toContainElement(
      screen.getByRole("button", { name: SAVE_NAME }),
    );
    expect(own).not.toContainElement(
      screen.getByRole("button", { name: DISCARD_NAME }),
    );
  });

  it("подсказка и «Saving a copy…» стоят в постоянной области status, ошибки — в области alert, которая уже есть в странице", async () => {
    let finish: (() => void) | null = null;

    answerCopyWith(
      () =>
        new Promise((resolve) => {
          finish = (): void => {
            resolve({ status: "invalid" });
          };
        }),
    );
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitForChoice();

    const group = screen.getByRole("group", {
      name: "Changes from another tab",
    });
    const status = within(group).getByRole("status");
    const alert = within(group).getByRole("alert");

    expect(status).toHaveTextContent(NOTICE);
    expect(alert).toBeEmptyDOMElement();

    click(SAVE_NAME);
    await waitFor(() => {
      expect(status).toHaveTextContent("Saving a copy…");
    });

    await waitFor(() => {
      expect(finish).not.toBeNull();
    });
    (finish as unknown as () => void)();

    // Те же узлы: текст появился внутри уже существующей области.
    await waitFor(() => {
      expect(alert).toHaveTextContent("This copy can't be saved.");
    });
    expect(status).toBeEmptyDOMElement();
    expect(within(group).getByRole("alert")).toBe(alert);
  });

  it("новая валидная запись и старая нечитаемая: выбора нет, нечитаемая удалена", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    await seedBrokenDraft("tab-broken", 1000);
    renderDraft();
    await waitFor(() => {
      expect(getCreateCalls()).toHaveLength(1);
    });
    await waitFor(async () => {
      const ids = await getPageIds();

      expect(ids).toHaveLength(1);
      expect(ids).not.toContain("tab-broken");
      expect(ids).not.toContain("tab-new");
    });

    expect(getFragmentJson(getPage().yDocument)).toContain("Beta text");
    expect(getPage().hasAbandonedDraftCopy).toBe(false);
    expect(getHeldPageIds()).toEqual([]);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("нечитаемая запись и читаемая запись другой вкладки: выбор только для читаемой, копия из неё, нечитаемая удалена", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await seedDraft("tab-new", "Beta text", { updatedAt: 3000 });
    await seedDraft("tab-old", "Alpha text", { updatedAt: 2000 });
    await seedBrokenDraft("tab-broken", 1000);
    renderDraft();
    await waitForChoice();

    expect(getHeldPageIds()).toEqual(["tab-old"]);
    await waitFor(async () => {
      expect(await getPageIds()).not.toContain("tab-broken");
    });

    click(SAVE_NAME);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const sent = getSentJson(getCreateCalls().at(-1));

    expect(sent).toContain("Alpha text");
    expect(sent).not.toContain("Beta text");
    await waitFor(async () => {
      const ids = await getPageIds();

      expect(ids).toHaveLength(1);
      expect(ids).not.toContain("tab-old");
    });
  });

  it("запись без полей черновика считается брошенной: выбор есть, копия из неё", async () => {
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    await seedDraft("tab-plain", "Plain text", {
      updatedAt: 1000,
      isPlain: true,
    });
    renderDraft();
    await waitForChoice();

    expect(getHeldPageIds()).toEqual(["tab-plain"]);
    expect(getFragmentJson(getPage().yDocument)).not.toContain("Plain text");

    click(SAVE_NAME);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/documents/${COPY_ID}`);
    });

    const sent = getSentJson(getCreateCalls().at(-1));

    expect(sent).toContain("Plain text");
    expect(sent).not.toContain("Beta text");
  });

  it("запись без полей черновика одна: черновик пустой, выбор есть", async () => {
    await seedDraft("tab-plain", "Plain text", {
      updatedAt: 1000,
      isPlain: true,
    });
    renderDraft();
    await waitForChoice();

    expect(getFragmentJson(getPage().yDocument)).not.toContain("Plain text");
    expect(getHeldPageIds()).toEqual(["tab-plain"]);
    expect(documentCreateAction).not.toHaveBeenCalled();
  });

  it("session-changed черновика прячет выбор: остаётся один Reload", async () => {
    vi.mocked(documentCreateAction).mockImplementation((payload) =>
      Promise.resolve(
        payload.draftId === DRAFT_ID
          ? { status: "session-changed" }
          : COPY_CREATED,
      ),
    );
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitFor(() => {
      expect(getPage().draftStatus).toBe("session-changed");
    });

    expect(getPage().hasAbandonedDraftCopy).toBe(false);
    expect(getButtonNames()).toEqual(["Reload"]);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("session-changed соединения прячет выбор: остаётся один Reload", async () => {
    vi.mocked(documentCreateAction).mockImplementation((payload) =>
      Promise.resolve(
        payload.draftId === DRAFT_ID
          ? { ...COPY_CREATED, data: { ...COPY_CREATED.data, id: DOCUMENT.id } }
          : COPY_CREATED,
      ),
    );
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });
    renderDraft();
    await waitFor(() => {
      expect(getConnections()).toHaveLength(1);
    });
    expect(getButtonNames()).toEqual(["Save as a copy", "Discard changes"]);

    act(() => {
      getLastConnection().fail("session-changed");
    });
    await waitFor(() => {
      expect(getPage().collaboration?.status).toBe("session-changed");
    });

    expect(getPage().hasAbandonedDraftCopy).toBe(false);
    expect(getButtonNames()).toEqual(["Reload"]);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("писатель брошенных копий ничего не пишет: после signed-out, taken и размонтирования записи те же, он только держит (keep), не слушает", async () => {
    await seedDraft("tab-old", "Alpha text", { updatedAt: 1000 });
    await seedDraft("tab-new", "Beta text", { updatedAt: 2000 });

    const { unmount } = renderDraft();

    await waitForChoice();
    await waitFor(async () => {
      expect(await getPageIds()).not.toContain("tab-new");
    });

    const before = await readDraftCopies();
    const abandoned = writerSpy.writers.find(
      ({ key }) =>
        key.documentKey === DRAFT_KEY &&
        !before.some(({ pageId }) => pageId === key.pageId),
    );

    expect(abandoned?.calls.map(({ name }) => name)).toEqual(["keep"]);

    const otherTab = new BroadcastChannel("driftless-local-copies");

    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    await waitFor(() => {
      expect(getPage().draftStatus).toBe("signed-out");
    });
    otherTab.postMessage({
      type: "taken",
      keys: [{ userId: USER.id, documentKey: DRAFT_KEY, pageId: "tab-old" }],
    });
    unmount();
    otherTab.postMessage({ type: "signed-out", userId: USER.id });
    otherTab.postMessage({
      type: "taken",
      keys: [{ userId: USER.id, documentKey: DRAFT_KEY, pageId: "tab-old" }],
    });
    // Give the channel's messages a task to arrive.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    otherTab.close();

    expect(abandoned?.calls.map(({ name }) => name)).toEqual(["keep"]);

    const after = await readDraftCopies();
    const abandonedOld = before.find(({ pageId }) => pageId === "tab-old");

    expect(after.find(({ pageId }) => pageId === "tab-old")?.revision).toBe(
      abandonedOld?.revision,
    );
    // Sign out took the page's own record (its writer was attached); the
    // abandoned record is as it was, and the abandoned writer made none.
    expect(after.map(({ pageId }) => pageId)).toEqual(["tab-old"]);
  });
});

// The offline snapshot of the page (ADR-0023, decisions 2 and 6; ticket
// offline-first/03): kept in its own database, never in the way of the
// editor or the local copies.
describe("DocumentSaveProvider: offline snapshot", () => {
  const readSnapshot = async (): Promise<
    Awaited<ReturnType<typeof readOfflineSnapshot>>
  > => {
    return await readOfflineSnapshot(USER.id, DOCUMENT.id, {
      cookieHeader: "",
    });
  };

  it("is written after the first sync with the generation", async () => {
    useFakeTimeouts();
    const room = createRoom();

    expect((await readSnapshot()).status).toBe("none");

    await renderSynced(room, "owner");
    await settle();

    const read = await readSnapshot();

    expect(read.status).toBe("found");

    if (read.status === "found") {
      expect(read.snapshot.head).toMatchObject({
        userId: USER.id,
        documentId: DOCUMENT.id,
        access: "owner",
        generation: fake.generation,
        trashedAt: null,
      });
      expect(read.snapshot.state.byteLength).toBeGreaterThan(0);
    }
  });

  it("follows the changes no more than once per interval", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom(), "owner");
    await settle();

    const first = await readSnapshot();
    const firstBytes =
      first.status === "found" ? first.snapshot.head.bytes : -1;

    typeInPage(" more text, so the state grows");
    await advance(9000);

    const early = await readSnapshot();

    expect(early.status === "found" && early.snapshot.head.bytes).toBe(
      firstBytes,
    );

    await advance(2000);

    const later = await readSnapshot();

    expect(
      later.status === "found" && later.snapshot.head.bytes,
    ).toBeGreaterThan(firstBytes);
  });

  it("a final status that says the access is gone deletes it", async () => {
    useFakeTimeouts();
    await renderSynced(createRoom(), "owner");
    await settle();

    expect((await readSnapshot()).status).toBe("found");

    act(() => {
      getLastConnection().fail("access-revoked");
    });
    await settle();

    expect((await readSnapshot()).status).toBe("none");
  });

  it("writes nothing before the first sync", async () => {
    useFakeTimeouts();
    renderPage("owner");
    await settle();

    expect((await readSnapshot()).status).toBe("none");
  });
});
