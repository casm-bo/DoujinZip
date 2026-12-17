import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isImageFile } from "../utils/imageFiles.js";

export async function fingerprintLibraryFolder(root: string, maxDepth: number) {
  const hash = createHash("sha256");
  const pending = [{ directory: root, depth: 0 }];
  while (pending.length) {
    const { directory, depth } = pending.pop()!;
    const entries = (await fs.readdir(directory, { withFileTypes: true }))
      .filter(({ name }) => !name.startsWith("."))
      .sort((first, second) =>
        first.name < second.name ? -1 : first.name > second.name ? 1 : 0,
      );
    hash.update(JSON.stringify(path.relative(root, directory)));
    const files: string[] = [];
    for (const entry of entries) {
      const item = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) return null;
      if (entry.isDirectory() && depth < maxDepth) {
        pending.push({ directory: item, depth: depth + 1 });
      } else if (
        entry.isFile() &&
        (/\.(zip|cbz)$/i.test(entry.name) ||
          isImageFile(entry.name) ||
          entry.name.toLowerCase() === "info.txt")
      ) {
        files.push(item);
      }
    }
    for (let start = 0; start < files.length; start += 32) {
      const stats = await Promise.all(
        files.slice(start, start + 32).map(async (file) => {
          const { size, mtimeMs, ctimeMs } = await fs.stat(file);
          return [path.relative(root, file), size, mtimeMs, ctimeMs];
        }),
      );
      hash.update(JSON.stringify(stats));
    }
  }
  return hash.digest("hex");
}
