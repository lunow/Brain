import { afterEach, describe, expect, it } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import { queryClient } from "./queryClient";

describe("queryClient offline", () => {
  afterEach(() => onlineManager.setOnline(true));

  it("runs queries and mutations with no network (all local Tauri commands)", async () => {
    onlineManager.setOnline(false);
    await expect(queryClient.fetchQuery({ queryKey: ["offline-test"], queryFn: async () => "file text" })).resolves.toBe(
      "file text",
    );
    const mutation = queryClient.getMutationCache().build(queryClient, { mutationFn: async () => "saved" });
    await expect(mutation.execute(undefined)).resolves.toBe("saved");
  });
});
