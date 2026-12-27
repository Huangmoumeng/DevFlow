import { useRef, useState } from "react";
import { getHistory } from "../api";

type HistoryPage = Awaited<ReturnType<typeof getHistory>> & {
  cursors: string[];
};

export function useHistory() {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [paging, setPaging] = useState(false);
  const request = useRef(0);

  function close() {
    request.current++;
    setPage(null);
    setPaging(false);
  }
  async function show(cursors: string[]) {
    const id = ++request.current;
    setPaging(true);
    try {
      const result = await getHistory(cursors.at(-1));
      if (request.current === id) setPage({ ...result, cursors });
    } catch (error) {
      if (request.current === id) throw error;
    } finally {
      if (request.current === id) setPaging(false);
    }
  }
  return {
    page,
    paging,
    close,
    open: () => show([]),
    previous: async () => {
      if (page?.cursors.length) await show(page.cursors.slice(0, -1));
    },
    next: async () => {
      if (page?.next) await show([...page.cursors, page.next]);
    },
  };
}
