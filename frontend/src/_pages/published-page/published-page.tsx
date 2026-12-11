import { PRODUCT_NAME } from "@shared/index";
import { type Metadata } from "next";
import { notFound } from "next/navigation";
import { type FC } from "react";
import { StaticDocumentContent } from "~/_pages/document-editor/libs/components/static-document-content/static-document-content";
import { getDocumentExtensions } from "~/_pages/document-editor/libs/extensions/extensions";
import { getDateLabel } from "~/libs/helpers/helpers";
import { getPublishedPage } from "~/packages/document-publications/api/api";

type Properties = {
  params: Promise<{ token: string }>;
};

const RATE_LIMITED_MESSAGE = "Too many requests. Try again in a minute.";

// `/p/<token>` (ADR-0029, decisions 4, 5 and 14): the snapshot of a published
// document for anyone with the link. A server component: the text is in the
// HTML, no editor, sidebar, user menu or bell, and nothing is read from the
// session, so a guest, a signed-in stranger and the owner get the same page.
// The token is the only thing the page knows; no document id, owner or
// comment ever reaches it. Every "no" of the backend is the page's 404
// (`notFound()`); a 429 is a message with status 200, since a page cannot set
// its own status (the headers are `Cache-Control: no-store` and
// `X-Robots-Tag`, set in next.config.ts).
const PublishedPage: FC<Properties> = async ({ params }) => {
  const { token } = await params;
  const result = await getPublishedPage(token);

  if (result.status === "not-found") {
    notFound();
  }

  if (result.status === "rate-limited") {
    return (
      <main className="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-6 px-4">
        <p role="status" className="text-sm text-muted-foreground">
          {RATE_LIMITED_MESSAGE}
        </p>
      </main>
    );
  }

  const { page } = result;
  const now = new Date();
  const extensions = getDocumentExtensions("", {
    attachmentSource: { kind: "publication", token },
  });
  const publishedLabel = `Published ${getDateLabel(new Date(page.publishedAt), now)}`;
  const updatedLabel =
    page.updatedAt === page.publishedAt
      ? null
      : `Updated ${getDateLabel(new Date(page.updatedAt), now)}`;

  return (
    <main className="mx-auto w-full max-w-[720px] px-4 py-6 md:px-6 md:py-8 print:max-w-none print:p-0">
      <article aria-label={page.title}>
        <StaticDocumentContent
          content={page.content}
          extensions={extensions}
          editedLabel=""
          hasPlaceholders={false}
        />
      </article>
      <footer className="mt-10 border-t pt-4 text-sm text-muted-foreground">
        <p>{publishedLabel}</p>
        {updatedLabel !== null && <p>{updatedLabel}</p>}
      </footer>
    </main>
  );
};

// The 404 of the page: one answer for an unknown token, a withdrawn page, a
// document in Trash and a token of the wrong shape.
const PublishedNotFoundPage: FC = () => {
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-2 px-4">
      <h1 className="text-2xl font-semibold tracking-tight">
        This page isn&rsquo;t available
      </h1>
      <p className="text-sm text-muted-foreground">
        The link may be wrong, or the page is no longer published.
      </p>
    </main>
  );
};

// The tab's title is the snapshot's; search engines are told to keep the page
// out of their index (the headers say the same), and there is no description
// or Open Graph data, so a pasted link shows no preview of the text.
const generatePublishedMetadata = async ({
  params,
}: Properties): Promise<Metadata> => {
  const { token } = await params;
  const result = await getPublishedPage(token);

  return {
    title: result.status === "found" ? result.page.title : PRODUCT_NAME,
    description: null,
    robots: { index: false, follow: false },
  };
};

export { generatePublishedMetadata, PublishedNotFoundPage, PublishedPage };
