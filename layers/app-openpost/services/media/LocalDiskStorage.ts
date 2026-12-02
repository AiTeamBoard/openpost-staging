import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ENV_DEFAULTS, WorkflowError, type MediaStorage, type StoredFile } from "../workflow/contracts.js";

/** `details.reason` of the VALIDATION error thrown when a stream exceeds maxBytes (routes map it to 413). */
export const TOO_LARGE = "too_large";

/**
 * Byte storage on local disk under `root` (MEDIA_ROOT). Storage paths are relative, `/`-separated,
 * without `..` segments; anything resolving outside the root is rejected.
 */
export function createLocalDiskStorage(root: string = process.env.MEDIA_ROOT ?? ENV_DEFAULTS.MEDIA_ROOT): MediaStorage {
  const rootAbs = path.resolve(root);

  function resolveSafe(storagePath: string): string {
    if (typeof storagePath !== "string" || !storagePath || storagePath.includes("\0")) {
      throw new WorkflowError("VALIDATION", "Invalid storage path");
    }
    if (path.isAbsolute(storagePath) || path.win32.isAbsolute(storagePath) || /^[\\/]/.test(storagePath)) {
      throw new WorkflowError("VALIDATION", "Absolute storage paths are not allowed");
    }
    const segments = storagePath.split(/[\\/]+/);
    if (segments.some((s) => s === ".." || s === ".")) {
      throw new WorkflowError("VALIDATION", "Path traversal is not allowed");
    }
    const full = path.resolve(rootAbs, storagePath);
    if (!full.startsWith(rootAbs + path.sep)) {
      throw new WorkflowError("VALIDATION", "Storage path escapes the media root");
    }
    return full;
  }

  return {
    localPath(storagePath: string): string {
      return resolveSafe(storagePath);
    },

    async put(storagePath: string, body: Readable, opts: { maxBytes: number }): Promise<StoredFile> {
      const full = resolveSafe(storagePath);
      await mkdir(path.dirname(full), { recursive: true });
      const tmp = `${full}.${randomBytes(6).toString("hex")}.part`;
      let size = 0;
      const limiter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > opts.maxBytes) {
            cb(new WorkflowError("VALIDATION", `File exceeds the limit of ${opts.maxBytes} bytes`, { reason: TOO_LARGE, maxBytes: opts.maxBytes }));
            return;
          }
          cb(null, chunk);
        },
      });
      try {
        await pipeline(body, limiter, createWriteStream(tmp, { flags: "wx" }));
        await rename(tmp, full);
      } catch (err) {
        await unlink(tmp).catch(() => undefined);
        throw err;
      }
      return { storagePath, size };
    },

    async get(storagePath, range) {
      const full = resolveSafe(storagePath);
      let size: number;
      try {
        size = (await stat(full)).size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new WorkflowError("NOT_FOUND", "File not found");
        throw err;
      }
      if (!range) return { stream: createReadStream(full), size };
      const start = range.start;
      const end = Math.min(range.end ?? size - 1, size - 1);
      if (!Number.isInteger(start) || start < 0 || start >= size || end < start) {
        throw new WorkflowError("VALIDATION", "Range not satisfiable", { reason: "range", size });
      }
      return { stream: createReadStream(full, { start, end }), size };
    },

    async stat(storagePath) {
      const full = resolveSafe(storagePath);
      try {
        const s = await stat(full);
        return s.isFile() ? { size: s.size } : null;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },

    async remove(storagePath) {
      const full = resolveSafe(storagePath);
      await unlink(full).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
      });
    },
  };
}
