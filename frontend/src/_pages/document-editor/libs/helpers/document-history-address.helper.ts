// The history mode's place in the page's address (ticket
// version-history-view/04): `?history` is the mode open on its list,
// `?history=<versionId>` a version open in it, and `&compare=` what that
// version is compared with: another version's id, `current` (the page's
// document) or `previous` (the version before it). The Changes / Side by
// side view is not in the address. Other parameters and the hash are kept.
const HistoryAddressParameter = {
  HISTORY: "history",
  COMPARE: "compare",
} as const;

type HistoryAddress = {
  // Null: the mode is open on its list.
  versionId: null | string;
  // Null: no comparison. Read only with a version.
  compare: null | string;
};

// What the address asks of the history mode, or null when it asks nothing.
const readHistoryAddress = (href: string): HistoryAddress | null => {
  const { searchParams } = new URL(href);
  const history = searchParams.get(HistoryAddressParameter.HISTORY);

  if (history === null) {
    return null;
  }

  const compare = searchParams.get(HistoryAddressParameter.COMPARE);

  return {
    versionId: history === "" ? null : history,
    compare: history === "" || compare === "" ? null : compare,
  };
};

// The page's address (path, query and hash, for history.pushState and
// replaceState) with the mode's parameters set to `address`, or removed
// when it is null. `?history` with no version is written bare, without
// "=".
const getHistoryAddress = (
  href: string,
  address: HistoryAddress | null,
): string => {
  const url = new URL(href);

  url.searchParams.delete(HistoryAddressParameter.HISTORY);
  url.searchParams.delete(HistoryAddressParameter.COMPARE);

  const parts = [url.searchParams.toString()];

  if (address !== null) {
    parts.push(
      address.versionId === null
        ? HistoryAddressParameter.HISTORY
        : `${HistoryAddressParameter.HISTORY}=${encodeURIComponent(address.versionId)}`,
    );

    if (address.versionId !== null && address.compare !== null) {
      parts.push(
        `${HistoryAddressParameter.COMPARE}=${encodeURIComponent(address.compare)}`,
      );
    }
  }

  const query = parts.filter((part) => part !== "").join("&");

  return `${url.pathname}${query === "" ? "" : `?${query}`}${url.hash}`;
};

// The address as getHistoryAddress writes it, to compare with one.
const getCurrentAddress = (): string => {
  const { pathname, search, hash } = window.location;

  return `${pathname}${search}${hash}`;
};

export {
  getCurrentAddress,
  getHistoryAddress,
  type HistoryAddress,
  HistoryAddressParameter,
  readHistoryAddress,
};
