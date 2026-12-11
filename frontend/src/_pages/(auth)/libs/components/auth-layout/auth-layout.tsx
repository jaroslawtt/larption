import { PRODUCT_NAME } from "@shared/index";
import Link from "next/link";
import { type FC, type PropsWithChildren, type ReactNode } from "react";
import { AppRoute } from "~/libs/enums/enums";

// Групповой layout маршрута (auth): Next подставляет children по URL страницы и
// aside — по слоту @aside (ADR-0004). Элемент <aside> рендерит сама полоса, здесь
// только место под неё.
type Properties = PropsWithChildren<{
  aside: ReactNode;
}>;

const AuthLayout: FC<Properties> = ({ aside, children }) => {
  return (
    <div className="flex min-h-svh">
      {/* Макет 1280px: форма держит 768px, полоса забирает остаток и растёт.
          Каждая страница группы имеет свою полосу, поэтому ширина безусловна. */}
      <div className="flex min-h-svh min-w-0 flex-1 flex-col p-4 sm:p-10 lg:w-[768px] lg:flex-none lg:shrink-0">
        <Link
          href={AppRoute.ROOT}
          className="flex w-fit items-center gap-2.5 rounded-md opacity-100 transition-opacity outline-none hover:opacity-70 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span
            aria-hidden
            className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            >
              <path d="M4 7h16" />
              <path d="M4 12h10" />
              <path d="M4 17h7" />
            </svg>
          </span>
          <span className="text-sm font-semibold tracking-tight">
            {PRODUCT_NAME}
          </span>
        </Link>
        <main className="flex flex-1 items-center justify-center py-6 sm:py-10">
          <div className="w-90 max-w-full">{children}</div>
        </main>
      </div>
      {aside}
    </div>
  );
};

export { AuthLayout };
