import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ServerApplication } from "./server-application.package";
import { ApiPath, HttpCode } from "~/libs/enums/enums";
import { HttpError } from "~/libs/exceptions/exceptions";
import { encrypt } from "~/libs/packages/encrypt/encrypt";
import { deleteTestUsersByEmail } from "~/libs/test-helpers/test-helpers";
import { UserEntity, userRepository } from "~/packages/users/users";

// One application whose only controller throws whatever the test hands it.
const appThrowing = (handler: () => Promise<never>): Hono => {
  const routes = new Hono();
  routes.post("/fail", handler);

  return new ServerApplication({
    controllers: {
      [ApiPath.ACCOUNT]: { routes: new Hono() },
      [ApiPath.AUTH]: { routes },
      [ApiPath.COLLABORATION]: { routes: new Hono() },
      [ApiPath.DOCUMENTS]: { routes: new Hono() },
      [ApiPath.LABELS]: { routes: new Hono() },
      [ApiPath.NOTIFICATIONS]: { routes: new Hono() },
      [ApiPath.SHARE_LINKS]: { routes: new Hono() },
      [ApiPath.PUBLISHED]: { routes: new Hono() },
      [ApiPath.SPACE_LINKS]: { routes: new Hono() },
      [ApiPath.SPACES]: { routes: new Hono() },
      [ApiPath.USERS]: { routes: new Hono() },
    },
    port: 0,
  }).app;
};

const post = async (app: Hono): Promise<Response> => {
  return await app.request(`${ApiPath.AUTH}/fail`, { method: "POST" });
};

const consoleError = spyOn(console, "error").mockImplementation(() => {});

afterEach(() => {
  consoleError.mockClear();
});

// bun test runs every file in one process: put console.error back.
afterAll(() => {
  consoleError.mockRestore();
});

describe("ServerApplication onError", () => {
  test("an HttpError answers its status with { message }", async () => {
    const app = appThrowing(() => {
      throw new HttpError({ message: "Taken", status: HttpCode.CONFLICT });
    });

    const response = await post(app);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: "Taken" });
    expect(consoleError).not.toHaveBeenCalled();
  });

  test("Hono's HTTPException passes through with its own status", async () => {
    const app = appThrowing(() => {
      throw new HTTPException(401, { message: "No session" });
    });

    const response = await post(app);

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("No session");
  });

  test("a plain Error is a bare 500 and its message is not logged", async () => {
    const app = appThrowing(() => {
      throw new Error("secret detail ada@example.com");
    });

    const response = await post(app);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Internal Server Error");
    expect(consoleError).toHaveBeenCalledWith("Unhandled error", {
      name: "Error",
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "ada@example.com",
    );
  });

  test("a database error logs its SQLSTATE, not the email or the password hash", async () => {
    const email = `nul-${crypto.randomUUID()}@example.com`;
    const passwordHash = await encrypt.hash("lovelace1");
    // Postgres refuses U+0000 in text; the shared schema stops it at the
    // endpoint, so the repository is called directly to reach the database.
    const app = appThrowing(async () => {
      await userRepository.create(
        UserEntity.initializeNew({
          email,
          fullName: "Ada\u0000Lovelace",
          passwordHash,
        }),
      );

      throw new Error("The insert was expected to fail.");
    });

    try {
      const response = await post(app);

      expect(response.status).toBe(500);
      expect(await response.text()).toBe("Internal Server Error");

      const logged = JSON.stringify(consoleError.mock.calls);
      expect(logged).not.toContain("$argon2");
      expect(logged).not.toContain(email);
      // 22021: invalid byte sequence — Postgres refuses U+0000 in text.
      expect(consoleError.mock.calls[0]?.[1]).toEqual({
        name: "DrizzleQueryError",
        code: "22021",
      });
    } finally {
      await deleteTestUsersByEmail([email]);
    }
  });
});
