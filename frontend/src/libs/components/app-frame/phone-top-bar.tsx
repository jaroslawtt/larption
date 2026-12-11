"use client";
import { type FC } from "react";

type Properties = {
  // The screen's name, plain truncated text: the page keeps its own `h1`.
  title: string;
};

// The 52 px bar above `main` below 768 px: the menu button, the title and the
// notifications bell (its popover opens downward).
const PhoneTopBar: FC<Properties> = () => {
  throw new Error("not implemented");
};

export { PhoneTopBar };
