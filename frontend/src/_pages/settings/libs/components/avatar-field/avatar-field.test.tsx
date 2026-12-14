import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAvatarPicture } from "../../helpers/helpers";
import { AvatarField } from "./avatar-field";
import {
  accountAvatarRemoveAction,
  accountAvatarUploadAction,
} from "~/packages/users/users";

vi.mock("~/packages/users/users", () => ({
  accountAvatarRemoveAction: vi.fn(),
  accountAvatarUploadAction: vi.fn(),
}));

// The real crop on a recorded canvas; only the reading of the file, which
// needs a browser's decoder, is faked.
vi.mock("../../helpers/helpers", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readAvatarPicture: vi.fn(),
}));

type Drawn = { canvas: HTMLCanvasElement; args: unknown[] };

let drawn: Drawn[] = [];
// What the canvas encodes to: a WebP of `encodedSize` bytes.
let encodedSize = 3;

const makePicture = () => {
  const bitmap = { width: 400, height: 300, close: vi.fn() };

  return { bitmap, url: "blob:editor" };
};

beforeEach(() => {
  drawn = [];
  encodedSize = 3;
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        translate: () => {},
        rotate: () => {},
        drawImage: (...args: unknown[]) => {
          drawn.push({ canvas: this, args });
        },
      } as unknown as CanvasRenderingContext2D;
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback) => {
      callback(new Blob([new Uint8Array(encodedSize)], { type: "image/webp" }));
    },
  );
});

const USER_ID = "8c2b0a3e-1f4d-4b6a-9e2c-7d5f3a1b0c9e";

const renderField = (avatarVersion: null | number = null) => {
  const onChanged = vi.fn();

  render(
    <AvatarField
      userId={USER_ID}
      initials="AL"
      avatarVersion={avatarVersion}
      onChanged={onChanged}
    />,
  );

  return { onChanged };
};

const choose = (file: File): void => {
  fireEvent.change(screen.getByLabelText("Choose a photo"), {
    target: { files: [file] },
  });
};

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const openCrop = async (file: File) => {
  const picture = makePicture();

  vi.mocked(readAvatarPicture).mockResolvedValue({
    bitmap: picture.bitmap as unknown as ImageBitmap,
    url: picture.url,
  });
  choose(file);

  const dialog = await screen.findByRole("dialog", { name: "Crop photo" });

  return { picture, dialog };
};

describe("AvatarField (ADR-0024, decision 9)", () => {
  it("opens Crop photo on a chosen file and sends nothing yet", async () => {
    renderField();

    const file = new File(["big"], "me.jpg", { type: "image/jpeg" });
    const { picture } = await openCrop(file);

    expect(readAvatarPicture).toHaveBeenCalledWith(file);
    expect(accountAvatarUploadAction).not.toHaveBeenCalled();
    expect(picture.bitmap.close).not.toHaveBeenCalled();
  });

  it("Save sends one square picture cut from the crop and reports the new version", async () => {
    vi.mocked(accountAvatarUploadAction).mockResolvedValue({
      status: "success",
      data: { avatarVersion: 7 },
    });

    const { onChanged } = renderField();
    const { picture } = await openCrop(
      new File(["big"], "me.jpg", { type: "image/jpeg" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Save photo" }));

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledWith(7);
    });

    // The picture was drawn once, into a 256 by 256 square.
    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.canvas.width).toBe(256);
    expect(drawn[0]?.canvas.height).toBe(256);
    expect(drawn[0]?.args[0]).toBe(picture.bitmap);
    expect(accountAvatarUploadAction).toHaveBeenCalledTimes(1);

    const form = vi.mocked(accountAvatarUploadAction).mock.calls[0]?.[0];
    const sent = form?.get("avatar");

    expect(sent).toBeInstanceOf(Blob);
    expect((sent as Blob).type).toBe("image/webp");
    expect((sent as Blob).size).toBe(3);
    expect(screen.getByRole("status")).toHaveTextContent("Photo updated.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(picture.bitmap.close).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:editor");
  });

  it("Cancel closes the dialog, sends nothing and lets the picture go", async () => {
    const { onChanged } = renderField();
    const { picture } = await openCrop(
      new File(["x"], "me.png", { type: "image/png" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accountAvatarUploadAction).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(picture.bitmap.close).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:editor");
  });

  it("Esc cancels", async () => {
    renderField();
    await openCrop(new File(["x"], "me.png", { type: "image/png" }));

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accountAvatarUploadAction).not.toHaveBeenCalled();
  });

  it("shows only the last chosen picture and lets an earlier, later-read one go", async () => {
    const first = makePicture();
    const second = makePicture();
    const finish: ((value: null) => void)[] = [];
    const deferred = (picture: ReturnType<typeof makePicture>) =>
      new Promise<Awaited<ReturnType<typeof readAvatarPicture>>>((resolve) => {
        finish.push(() => {
          resolve({
            bitmap: picture.bitmap as unknown as ImageBitmap,
            url: picture.url,
          });
        });
      });

    first.url = "blob:first";
    second.url = "blob:second";
    vi.mocked(readAvatarPicture)
      .mockReturnValueOnce(deferred(first))
      .mockReturnValueOnce(deferred(second));

    renderField();
    choose(new File(["a"], "a.jpg", { type: "image/jpeg" }));
    choose(new File(["b"], "b.jpg", { type: "image/jpeg" }));

    // The second picture is read first, the first one after it.
    await act(async () => {
      finish[1]?.(null);
    });
    await act(async () => {
      finish[0]?.(null);
    });

    const dialog = screen.getByRole("dialog", { name: "Crop photo" });

    expect(dialog.querySelector("img[src='blob:second']")).not.toBeNull();
    expect(dialog.querySelector("img[src='blob:first']")).toBeNull();
    expect(first.bitmap.close).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:first");
    expect(second.bitmap.close).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:second");
  });

  it("lets a picture read after the field is gone go", async () => {
    const picture = makePicture();
    let finish: () => void = () => {};

    vi.mocked(readAvatarPicture).mockReturnValue(
      new Promise((resolve) => {
        finish = () => {
          resolve({
            bitmap: picture.bitmap as unknown as ImageBitmap,
            url: picture.url,
          });
        };
      }),
    );

    renderField();
    choose(new File(["a"], "a.jpg", { type: "image/jpeg" }));
    cleanup();

    await act(async () => {
      finish();
    });

    expect(picture.bitmap.close).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:editor");
  });

  it("refuses a picture the browser cannot read without opening the dialog or sending anything", async () => {
    vi.mocked(readAvatarPicture).mockResolvedValue(null);

    const { onChanged } = renderField();

    choose(new File(["x"], "x.svg", { type: "image/svg+xml" }));

    // The alert paragraph is always rendered, empty until a refusal: wait for
    // its text, not the element, which findByRole may return while empty.
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This picture can't be used",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accountAvatarUploadAction).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("refuses a crop past the server's size limit without sending it", async () => {
    encodedSize = 512 * 1024 + 1;

    renderField();
    await openCrop(new File(["x"], "me.png", { type: "image/png" }));
    fireEvent.click(screen.getByRole("button", { name: "Save photo" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This picture can't be used",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accountAvatarUploadAction).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and keeps the avatar as it was", async () => {
    vi.mocked(accountAvatarUploadAction).mockResolvedValue({
      status: "error",
      reason: "rate-limited",
      message: "Too many attempts. Try again later.",
    });

    const { onChanged } = renderField(3);

    await openCrop(new File(["x"], "x.png", { type: "image/png" }));
    fireEvent.click(screen.getByRole("button", { name: "Save photo" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Too many attempts. Try again later.",
      );
    });
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("has Remove only with an avatar; Remove reports null", async () => {
    vi.mocked(accountAvatarRemoveAction).mockResolvedValue({
      status: "success",
      data: null,
    });

    renderField(null);
    expect(screen.queryByRole("button", { name: "Remove photo" })).toBeNull();

    const { onChanged } = renderField(5);

    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledWith(null);
    });
    expect(screen.getAllByRole("status").at(-1)).toHaveTextContent(
      "Photo removed.",
    );
  });

  it("runs one request at a time: buttons are aria-disabled and a second press is ignored", async () => {
    let finish: (value: { status: "success"; data: null }) => void = () => {};

    vi.mocked(accountAvatarRemoveAction).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    renderField(5);

    const remove = screen.getByRole("button", { name: "Remove photo" });

    fireEvent.click(remove);
    fireEvent.click(remove);

    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Upload photo" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(accountAvatarRemoveAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ status: "success", data: null });
    });
  });
});
