import { useEffect, useState } from "react";

// How long a load runs before its skeleton is drawn. A load that answers
// sooner (a cached version, a fast server) goes straight from nothing to the
// content, with no skeleton flashing in between.
const SKELETON_DELAY_MS = 150;

// False when the component mounts, true once `delayMs` has passed while it
// stays mounted. The caller mounts it for the time a load runs, so the
// timer starts over with each load.
const useDelayedFlag = (delayMs: number = SKELETON_DELAY_MS): boolean => {
  const [isElapsed, setIsElapsed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsElapsed(true);
    }, delayMs);

    return () => {
      clearTimeout(timer);
    };
  }, [delayMs]);

  return isElapsed;
};

export { SKELETON_DELAY_MS, useDelayedFlag };
