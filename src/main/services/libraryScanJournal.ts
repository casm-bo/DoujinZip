import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import db from "../db/index.js";
import { isPathWithinLibraryRoot } from "../utils/libraryPath.js";

const runFile = promisify(execFile);
interface JournalSnapshot {
  Journal: string;
  Cursor: string;
  Paths: string[] | null;
}

export async function getLibraryScanSnapshot(folder: string, newOnly: boolean) {
  if (process.platform !== "win32" || !/^[a-z]:\\/i.test(folder)) return null;

  try {
    const root = path.resolve(folder);
    const actualRoot = await fs.realpath(root);
    if (root.toLowerCase() !== actualRoot.toLowerCase()) return null;

    const key = { folder: actualRoot.toLowerCase(), new_only: newOnly };
    const checkpoint = await db("LibraryScanCheckpoint").where(key).first();
    const script = path.join(
      app.isPackaged ? process.resourcesPath : path.resolve("src/main"),
      "static",
      "library-journal.ps1",
    );
    const executable = path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "RemoteSigned",
      "-File",
      script,
      "-Root",
      actualRoot,
    ];
    if (checkpoint)
      args.push("-Journal", checkpoint.journal, "-Cursor", checkpoint.cursor);
    const { stdout } = await runFile(executable, args, {
      windowsHide: true,
      timeout: 7000,
      maxBuffer: 1024 * 1024,
    });
    const snapshot = JSON.parse(stdout) as JournalSnapshot | null;
    if (
      !snapshot ||
      !/^\d+$/.test(snapshot.Journal) ||
      !/^\d+$/.test(snapshot.Cursor)
    )
      return null;

    let changedPaths = snapshot.Paths;
    try {
      if (changedPaths) {
        for (const changedPath of changedPaths) {
          if (
            !isPathWithinLibraryRoot(changedPath, root) ||
            (await fs.realpath(changedPath)).toLowerCase() !==
              changedPath.toLowerCase()
          ) {
            changedPaths = null;
            break;
          }
          const stat = await fs.lstat(changedPath);
          if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) {
            changedPaths = null;
            break;
          }
        }
      }
    } catch {
      changedPaths = null;
    }
    const updated = {
      ...key,
      journal: snapshot.Journal,
      cursor: snapshot.Cursor,
    };
    return {
      changedPaths,
      async save(eligible: boolean) {
        if (eligible) {
          await db("LibraryScanCheckpoint")
            .insert(updated)
            .onConflict(["folder", "new_only"])
            .merge();
        } else {
          await db("LibraryScanCheckpoint").where(key).delete();
        }
      },
    };
  } catch {
    return null;
  }
}
