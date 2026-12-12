import { parseId } from "../models/ids.js";
import { MediaFileModel } from "../models/MediaFile.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { PassThrough } from "node:stream";
import { WorkflowError, type Actor, type MediaService, type MediaStorage } from "../services/workflow/contracts.js";
import { TOO_LARGE } from "../services/media/LocalDiskStorage.js";
import { storagePathOf } from "../services/media/MediaServiceImpl.js";
import type { VideoProcessor } from "../services/video/processor.js";
import { FfmpegError } from "../services/video/ffmpeg.js";

export interface MediaRouterDeps {
  /** User cookie session or `Authorization: Bearer opw_…` worker key; wired by the integrator. */
  resolveActor: (req: Request) => Promise<Actor | null>;
  media: () => MediaService;
  storage: () => MediaStorage;
  /** ffmpeg frames and storyboards (optional: without it those routes answer 404). */
  video?: () => VideoProcessor | undefined;
}

/** Maps WorkflowError codes to HTTP status (VALIDATION with reason too_large → 413). */
export function httpStatusFor(err: unknown): number {
  if (!(err instanceof WorkflowError)) return 500;
  switch (err.code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "VALIDATION":
      return err.details?.reason === TOO_LARGE ? 413 : 400;
    case "CONFLICT":
    case "INVALID_TRANSITION":
    case "LEASE_LOST":
      return 409;
    default:
      return 500;
  }
}

function sendError(req: Request, res: Response, err: unknown): void {
  const status = httpStatusFor(err);
  if (status === 500) console.error("[openpost/media]", err);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  // The request body may be only partly read (aborted upload): close the connection instead of draining it.
  if (!req.complete) res.setHeader("Connection", "close");
  const body =
    err instanceof WorkflowError
      ? { error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }
      : { error: "INTERNAL", message: "Internal error" };
  res.status(status).json(body);
}

type Handler = (req: Request, res: Response, actor: Actor) => Promise<void>;

function mediaIdOf(raw: string): string {
  const id = parseId(raw);
  if (!id) throw new WorkflowError("NOT_FOUND", "Media not found");
  return id;
}

/** Feed the request to the service via a PassThrough so a failed write doesn't destroy the socket before we answer. */
function bodyOf(req: Request): PassThrough {
  const pass = new PassThrough();
  req.on("error", (e) => pass.destroy(e));
  req.pipe(pass);
  return pass;
}

const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** Single `bytes=` range → {start,end} (inclusive); "none" when absent/multi/malformed; "unsatisfiable". */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "none" | "unsatisfiable" {
  if (!header) return "none";
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "none";
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "unsatisfiable";
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

export function createMediaRouter(deps: MediaRouterDeps): express.Router {
  const router = express.Router();

  const withActor =
    (handler: Handler) =>
    async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
      try {
        const actor = await deps.resolveActor(req);
        if (!actor) {
          if (!req.complete) res.setHeader("Connection", "close");
          res.status(401).json({ error: "UNAUTHORIZED", message: "Authentication required" });
          return;
        }
        await handler(req, res, actor);
      } catch (err) {
        sendError(req, res, err);
      }
    };

  // `/media/12`, from before ids were uuids (post texts, notifications): on to the file's address now.
  router.get(/^\/media\/([1-9]\d{0,14})(\/[a-z]+)?$/, (req, res, next) => {
    const sequelize = MediaFileModel.sequelize!;
    void sequelize
      .query("SELECT new_id FROM legacy_ids WHERE entity = 'media_files' AND old_id = ? AND NOT dangling", { replacements: [Number(req.params[0])] })
      .then(([rows]) => {
        const id = (rows as Array<{ new_id: string }>)[0]?.new_id;
        if (!id) return next();
        const query = req.originalUrl.slice(req.originalUrl.indexOf("?") >>> 0);
        res.redirect(302, `/media/${id}${req.params[1] ?? ""}${req.originalUrl.includes("?") ? query : ""}`);
      })
      .catch(next);
  });

  router.get(
    "/media/:id",
    withActor(async (req, res, actor) => {
      const dto = await deps.media().get(actor, mediaIdOf(String(req.params.id)));
      const storagePath = dto.status === "ready" ? await storagePathOf(dto.id) : null;
      if (!storagePath) throw new WorkflowError("NOT_FOUND", "Media not found");

      const storage = deps.storage();
      const st = await storage.stat(storagePath);
      if (!st) throw new WorkflowError("NOT_FOUND", "Media file missing");
      const size = st.size;
      // Stored files are immutable (uuid path), so id+size identify the content.
      const etag = `"m${dto.id}-${size}"`;

      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("ETag", etag);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Type", dto.mimeType);
      // An SVG opened by its link is a document on our origin: no scripts, no requests, no access to the session.
      if (dto.mimeType === "image/svg+xml") res.setHeader("Content-Security-Policy", SVG_CSP);
      // ?download=1 → «Скачать оригинал»: the browser saves the file instead of playing it.
      const disposition = req.query.download ? "attachment" : "inline";
      res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(dto.name)}`);

      const inm = req.headers["if-none-match"];
      if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === "*")) {
        res.status(304).end();
        return;
      }

      let range = parseRange(req.headers.range, size);
      const ifRange = req.headers["if-range"];
      if (range !== "none" && ifRange && String(ifRange).trim() !== etag) range = "none";
      if (range === "unsatisfiable") {
        res.setHeader("Content-Range", `bytes */${size}`);
        res.status(416).end();
        return;
      }

      const partial = range !== "none" && size > 0;
      const r = partial ? (range as { start: number; end: number }) : null;
      res.status(r ? 206 : 200);
      res.setHeader("Content-Length", String(r ? r.end - r.start + 1 : size));
      if (r) res.setHeader("Content-Range", `bytes ${r.start}-${r.end}/${size}`);
      if (req.method === "HEAD" || size === 0) {
        res.end();
        return;
      }
      const { stream } = await storage.get(storagePath, r ?? undefined);
      await new Promise<void>((resolve) => {
        stream.on("error", (e) => {
          console.error("[openpost/media] read failed", e);
          res.destroy(e);
          resolve();
        });
        res.on("close", () => {
          stream.destroy();
          resolve();
        });
        stream.pipe(res);
      });
    }),
  );

  /** A derived file (frame / storyboard JPEG, playback MP4) after the media access check; Range works. */
  const sendDerived = (res: Response, file: string, contentType = "image/jpeg") =>
    new Promise<void>((resolve, reject) => {
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.sendFile(file, { headers: { "Content-Type": contentType } }, (err) => (err && !res.headersSent ? reject(err) : resolve()));
    });

  const videoOf = () => {
    const video = deps.video?.();
    if (!video) throw new WorkflowError("NOT_FOUND", "Video processing is not available");
    return video;
  };

  /** GET /media/:id/frame?t=12.5&w=640[&crop=square|circle] → JPEG of the video frame at t seconds (cached); `crop`: what a feed shows of it. */
  router.get(
    "/media/:id/frame",
    withActor(async (req, res, actor) => {
      const dto = await deps.media().get(actor, mediaIdOf(String(req.params.id)));
      const t = Number(req.query.t ?? 0);
      const w = Number(req.query.w ?? 640);
      if (!Number.isFinite(t) || t < 0) throw new WorkflowError("VALIDATION", "t must be seconds ≥ 0");
      const crop = req.query.crop === undefined ? undefined : String(req.query.crop);
      if (crop !== undefined && crop !== "square" && crop !== "circle") throw new WorkflowError("VALIDATION", "crop must be square or circle");
      let file: string;
      try {
        file = await videoOf().frameFile(dto.id, t, Number.isFinite(w) && w > 0 ? w : 640, crop);
      } catch (e) {
        if (e instanceof FfmpegError) throw new WorkflowError("NOT_FOUND", `No frame: ${e.message}`);
        throw e;
      }
      await sendDerived(res, file);
    }),
  );

  /** GET /media/:id/storyboard → the filmstrip sprite (layout in Media.av.storyboard). */
  router.get(
    "/media/:id/storyboard",
    withActor(async (req, res, actor) => {
      const dto = await deps.media().get(actor, mediaIdOf(String(req.params.id)));
      const file = await videoOf().storyboardFile(dto.id);
      if (!file) throw new WorkflowError("NOT_FOUND", "No storyboard yet");
      await sendDerived(res, file);
    }),
  );

  /** GET /media/:id/preview → the light playback copy (MP4, same timeline); 404 → play the original. */
  router.get(
    "/media/:id/preview",
    withActor(async (req, res, actor) => {
      const dto = await deps.media().get(actor, mediaIdOf(String(req.params.id)));
      const file = await videoOf().proxyFile(dto.id);
      if (!file) throw new WorkflowError("NOT_FOUND", "No playback copy yet");
      await sendDerived(res, file, "video/mp4");
    }),
  );

  router.put(
    "/api/agent/v1/uploads/:id",
    withActor(async (req, res, actor) => {
      const dto = await deps.media().receiveUpload(actor, mediaIdOf(String(req.params.id)), bodyOf(req), req.headers["content-type"]);
      res.status(200).json(dto);
    }),
  );

  router.post(
    "/api/media/upload",
    withActor(async (req, res, actor) => {
      const projectId = parseId(req.query.projectId);
      if (!projectId) throw new WorkflowError("VALIDATION", "projectId is required");
      const name = typeof req.query.name === "string" ? req.query.name : "";
      const generationPrompt = typeof req.query.generationPrompt === "string" ? req.query.generationPrompt : null;
      const dto = await deps.media().upload(actor, {
        projectId,
        name,
        mimeType: req.headers["content-type"] ?? "",
        body: bodyOf(req),
        generationPrompt,
      });
      res.status(201).json(dto);
    }),
  );

  return router;
}
