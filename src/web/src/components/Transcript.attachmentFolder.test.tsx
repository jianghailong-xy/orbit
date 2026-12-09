// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentFolder } from "../api";
import {
  AttachmentFolderContext,
  AttachmentResolverContext,
  ExportCtx,
  type RunEvent,
  Transcript,
} from "./Transcript";

/**
 * A reply that links a folder bundle (`file_upload` of a directory) by `[label](orbit-attachment:<id>)`: the link draws
 * the folder's pictures where it is, because its own download is only the manifest. A plain file stays a chip, and so
 * does a folder where the folder cannot be read: a failed read, a public page, a saved export.
 */

const SHOTS: AttachmentFolder = {
  id: "shots",
  name: "sbs-live",
  label: "before vs after",
  files: [
    ...Array.from({ length: 10 }, (_, n) => ({
      id: `p${n}`,
      path: `${String(n).padStart(2, "0")}-page.png`,
      mimeType: "image/png",
      sizeBytes: 100,
      expiredAt: null,
    })),
    {
      id: "log",
      path: "console.json",
      mimeType: "application/json",
      sizeBytes: 50,
      expiredAt: null,
    },
  ],
};

let container: HTMLDivElement;
let root: Root;
let readFolder: ReturnType<
  typeof vi.fn<(id: string) => Promise<AttachmentFolder | null>>
>;
let resolve: ReturnType<typeof vi.fn<(id: string) => Promise<string>>>;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  readFolder = vi.fn(async (id: string) => (id === "shots" ? SHOTS : null));
  resolve = vi.fn(async (id: string) => `blob:${id}`);
  URL.revokeObjectURL = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await act(async () => new Promise((done) => setTimeout(done, 0)));
  }
}

async function reply(
  text: string,
  reader: typeof readFolder | null = readFolder,
): Promise<void> {
  const events = [
    {
      seq: 1,
      type: "assistant",
      payload: { text },
      ts: "2026-12-04T00:00:00.000Z",
    },
  ] as unknown as RunEvent[];
  await act(async () =>
    root.render(
      <MemoryRouter>
        <AttachmentResolverContext.Provider value={resolve}>
          <AttachmentFolderContext.Provider value={reader}>
            <Transcript events={events} />
          </AttachmentFolderContext.Provider>
        </AttachmentResolverContext.Provider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

const LINKED =
  "Files:\n- [Before/after screenshots](orbit-attachment:shots)\n- [Inventory](orbit-attachment:inv)";

describe("a link to a folder bundle", () => {
  it("draws its pictures in a grid under the link text, eight before Show all", async () => {
    await reply(LINKED);
    const folder = container.querySelector(".md-folder")!;
    expect(folder).not.toBeNull();
    expect(folder.querySelector(".md-folder-title")?.textContent).toBe(
      "Before/after screenshots",
    );
    expect(folder.querySelector(".md-folder-count")?.textContent).toBe(
      "11 files",
    );
    const images = () => [
      ...folder.querySelectorAll<HTMLImageElement>("img.md-folder-image"),
    ];
    expect(images().map((img) => img.getAttribute("src"))).toEqual(
      ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"].map(
        (id) => `blob:${id}`,
      ),
    );
    expect(images()[0]!.alt).toBe("00-page.png");
    expect(
      [...folder.querySelectorAll(".md-folder-path")]
        .map((el) => el.textContent)
        .slice(0, 2),
    ).toEqual(["00-page.png", "01-page.png"]);

    const more = folder.querySelector<HTMLButtonElement>(".md-folder-more")!;
    expect(more.textContent).toBe("Show all 10 pictures");
    await act(async () => more.click());
    await settle();
    expect(images()).toHaveLength(10);
    expect(folder.querySelector(".md-folder-more")).toBeNull();
  });

  it("lists the files that are not pictures as chips, and a plain file link stays a chip", async () => {
    await reply(LINKED);
    const folder = container.querySelector(".md-folder")!;
    expect(
      [...folder.querySelectorAll(".md-folder-files .chat-file-name")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["console.json"]);
    const chips = [...container.querySelectorAll(".chat-file-name")].map(
      (el) => el.textContent,
    );
    expect(chips).toEqual(["console.json", "Inventory"]);
    expect(readFolder.mock.calls.map(([id]) => id).sort()).toEqual([
      "inv",
      "shots",
    ]);
  });

  it("stays a chip when the folder cannot be read", async () => {
    readFolder.mockRejectedValue(new Error("attachment shots: 500"));
    await reply(LINKED);
    expect(container.querySelector(".md-folder")).toBeNull();
    expect(
      [...container.querySelectorAll(".chat-file-name")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["Before/after screenshots", "Inventory"]);
  });

  it("stays a chip on a page that cannot read folders", async () => {
    await reply(LINKED, null);
    expect(container.querySelector(".md-folder")).toBeNull();
    expect(container.querySelectorAll(".chat-file-name")).toHaveLength(2);
  });

  it("stays a chip in a saved export", async () => {
    const events = [
      {
        seq: 1,
        type: "assistant",
        payload: { text: LINKED },
        ts: "2026-12-04T00:00:00.000Z",
      },
    ] as unknown as RunEvent[];
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ExportCtx.Provider value={{ images: new Map() } as never}>
            <AttachmentFolderContext.Provider value={readFolder}>
              <Transcript events={events} />
            </AttachmentFolderContext.Provider>
          </ExportCtx.Provider>
        </MemoryRouter>,
      ),
    );
    await settle();
    expect(container.querySelector(".md-folder")).toBeNull();
    expect(readFolder).not.toHaveBeenCalled();
  });
});
