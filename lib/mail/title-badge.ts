export type TitleTarget = {
  /** Current title, or an empty string when the page has no title element. */
  read: () => string;
  write: (title: string) => void;
};

/**
 * Prefixes a title that other code keeps replacing. The badge remembers exactly
 * what it wrote, so any other value is a new base title. That keeps prefixes
 * from stacking and leaves a subject such as "(2) tickets" intact.
 */
export function createTitleBadge({ read, write }: TitleTarget) {
  let base = "";
  let written: string | null = null;
  let count = 0;

  function sync() {
    const current = read();
    // Writing without a title element would create one that React does not own.
    if (!current) return;
    if (current !== written) base = current;
    const next = count > 0 ? `(${count}) ${base}` : base;
    if (next !== current) write(next);
    written = next;
  }

  return {
    sync,
    setCount(next: number) {
      count = next;
      sync();
    },
    clear() {
      if (written !== null && read() === written && written !== base) write(base);
      written = null;
      count = 0;
    },
  };
}

/** Keeps the badge on `document.title` until the returned `stop` is called. */
export function attachTitleBadge() {
  const badge = createTitleBadge({
    read: () => (titleElement() ? document.title : ""),
    write: (title) => {
      document.title = title;
    },
  });
  let watched: HTMLTitleElement | null = null;

  const observer = new MutationObserver(update);

  function update() {
    badge.sync();
    // Next streams metadata into the body on a full load, outside the head.
    const element = titleElement();
    if (element && element !== watched && !document.head.contains(element)) {
      watched = element;
      observer.observe(element, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    // Drop the record of our own write so that it cannot trigger another pass.
    observer.takeRecords();
  }

  observer.observe(document.head, {
    childList: true,
    characterData: true,
    subtree: true,
  });

  return {
    setCount(count: number) {
      badge.setCount(count);
      update();
    },
    stop() {
      observer.disconnect();
      badge.clear();
    },
  };
}

function titleElement() {
  for (const element of document.getElementsByTagName("title")) {
    if (element instanceof HTMLTitleElement) return element;
  }
  return null;
}
