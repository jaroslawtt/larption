"use client";
import { type FC, type ReactNode } from "react";

type Properties = {
  // The sidebar element, mounted only while the drawer is open.
  children: ReactNode;
};

// `Sheet side="left"`, `w-[280px] max-w-[85vw]`, no Close button, a hidden
// "Navigation" title; its open state is the AppNavigationProvider's.
const NavigationDrawer: FC<Properties> = () => {
  throw new Error("not implemented");
};

export { NavigationDrawer };
