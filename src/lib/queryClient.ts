import { QueryClient } from "@tanstack/react-query";

/* networkMode "always": React Query's default ("online") pauses every query
   and mutation while the OS reports no network, and resumes them only once
   it's back. Nearly everything here is a local Tauri command — reading a
   file, listing a folder, saving — so offline that left files stuck on
   "Loading…" and autosaves quietly parked. The few requests that do need the
   network (OpenRouter) fail with an error offline instead of hanging, which
   is the right outcome for them too. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: "always" },
    mutations: { networkMode: "always" },
  },
});
