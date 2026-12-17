# Code story — demo-content 06: a space test left the room registry unplugged

Kind: pr · Epic: demo-content · Ticket: 06 · PR: #TBD · Language: en

## 1. What was wrong
Three backend tests in `collaboration.test.ts`, the group "access through a space mid-session", timed out on CI and passed locally. Main went red after #386. The cause was test order, not timing: another test file left a no-op in place of the room registry, so a space change no longer closed the member's connection.
- Requirement: [Essence](../issues/06-нестабильный-тест-доступа-через-пространство.md#суть)

## 2. The production wiring the tests depend on
Code: `backend/src/packages/collaboration/collaboration.ts:68-69` · key lines: 69
```ts
// The same listener for roles that come from a space (ADR-0020, decision 1).
spaceAccessService.setAccessListener(collaborationRooms);
```
- What it does: when the collaboration barrel is first imported, it hands the room registry to the one `spaceAccessService` of the process. After a space move, role change or member removal commits, `SpaceAccessService.announce` calls the registry, which closes the member's connections with 4403 or 4000.
- Why here: spaces never import collaboration, so the barrel wires the two together once.
- Without it: a member who lost access through a space keeps editing until they reconnect.
- Risks and test gaps: `bun test` runs every backend test file in one process, and a module is evaluated once. A test that replaces this listener changes it for every file that runs after it.
- Requirement: [Work, item 1](../issues/06-нестабильный-тест-доступа-через-пространство.md#срез-работ)

## 3. The space-access tests now restore the registry, not a no-op
Code: `backend/src/packages/spaces/space-access.test.ts:915-921` · key lines: 920
```ts
  // `spaceAccessService` is the one instance of the whole process, and `bun
  // test` runs every test file in that process: a file that runs after this
  // one (collaboration.test.ts) needs the room registry the collaboration
  // barrel set as the listener, not a no-op (ticket demo-content/06).
  const restoreListener = (): void => {
    spaceAccessService.setAccessListener(collaborationRooms);
  };
```
- What it does: the two tests of "the listener is told after the commit" that install a recording or a throwing listener call `restoreListener()` in their `finally` blocks (lines 1018 and 1043). Before, those blocks installed `{ onMemberRemoved() {}, onRoleChanged() {} }`.
- Why here: the leak started in this file, so it is fixed here. `collaboration.test.ts` is unchanged, and no product code changed.
- Without it: whenever CI ran `space-access.test.ts` before `collaboration.test.ts`, the three tests failed. That happened in every failing attempt (run 49904641740 attempt 1, run 50073096647 attempts 1 and 2). In the only passing attempt the order was reversed. macOS lists the files in another order, so the tests passed locally.
- Risks and test gaps: the test file now imports the collaboration barrel. `server-application.ts` already loads that barrel, so nothing new is loaded. Other test files that call `set…Listener` were checked: they use their own service instances, not the shared ones.
- Requirement: [Work, item 2](../issues/06-нестабильный-тест-доступа-через-пространство.md#срез-работ)

## 4. A test that keeps the registry in place
Code: `backend/src/packages/spaces/space-access.test.ts:1047-1066` · key lines: 1048, 1058
```ts
  test("the room registry is the listener again after these tests", () => {
    const removed = spyOn(collaborationRooms, "onMemberRemoved");

    try {
      const change = {
        after: null,
        before: "viewer" as const,
        documentId: crypto.randomUUID(),
        userId: crypto.randomUUID(),
      };

      spaceAccessService.announce([change]);
      expect(removed).toHaveBeenCalledWith({
        documentId: change.documentId,
        userId: change.userId,
      });
    } finally {
      removed.mockRestore();
    }
  });
```
- What it does: it runs last in its `describe`, after both tests that swap the listener, and checks that an announced removal reaches `collaborationRooms`.
- Why here: it fails in the file that causes the leak, whatever order CI picks. A failure in `collaboration.test.ts` depends on that order.
- Without it: a later swap that forgets to restore would show up only as a timeout in another file, on some CI runs.
- Risks and test gaps: it relies on bun running tests of a `describe` in the order they are written. That is bun's default, and this suite has no `--randomize`.
- Requirement: [Check](../issues/06-нестабильный-тест-доступа-через-пространство.md#проверка)

## 5. How it was checked
- `bun test ./src/packages/spaces/space-access.test.ts ./src/packages/collaboration/collaboration.test.ts` in `backend/`, unchanged code: the same 3 tests fail with 5 s timeouts, as on CI.
- The new test alone (`-t "the listener is told after the commit"`) was red before the fix (1 fail), and all 3 tests passed after it.
- That file pair in that order, filtered to the group and the listener tests: 0 of 10 runs green before the fix, 30 of 30 after.
- `pnpm typecheck && pnpm lint && pnpm test`: exit 0. Backend 1184 pass, 0 fail. CI `ci-ok`.
