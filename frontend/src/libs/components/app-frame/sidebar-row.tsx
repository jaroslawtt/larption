"use client";
import { type FC, type ReactNode } from "react";
import { useAppNavigation } from "./app-navigation-provider";

type Properties = {
  sidebar: ReactNode;
};

// The sidebar in the row, from 768 px (`hidden md:flex`: CSS decides, so the
// first frame from the server is right). While the drawer is open the row's
// copy leaves the DOM, so the sidebar's ids (the search field, the section
// labels) are on the page once; the drawer is open only below 768 px, where
// the row is hidden anyway.
const SidebarRow: FC<Properties> = ({ sidebar }) => {
  const { isOpen } = useAppNavigation();

  return <div className="hidden md:flex">{isOpen ? null : sidebar}</div>;
};

export { SidebarRow };
