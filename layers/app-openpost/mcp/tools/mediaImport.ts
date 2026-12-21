import type { IMcpTool } from "@nodeknit/app-mcp";
import { openRemoteFile } from "../../services/media/remoteFile.js";
import { defineTool, idSchema, invalid, service, str, uuid, type Params } from "../util.js";

/** Media by a link: for a client that can't PUT bytes itself (ChatGPT passes files of the chat as `file`). */
export const mediaImportTools: IMcpTool[] = [
  defineTool({
    name: "openpost.content.media.import",
    group: "openpost.content",
    description:
      "Save a file to the project's media library: `file` (attached to the chat) or `url` (a public https link). Give exactly one. " +
      "Returns the media; use its `id` in `mediaIds`. Images, video, audio and PDF.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: idSchema("Project"),
        file: {
          type: "object",
          description: "A file from the chat.",
          properties: {
            download_url: { type: "string" },
            file_id: { type: "string" },
            mime_type: { type: "string" },
            file_name: { type: "string" },
          },
          required: ["download_url", "file_id"],
          additionalProperties: false,
        },
        url: { type: "string", description: "Public https link to the file itself." },
        name: { type: "string", maxLength: 255, description: "File name with an extension, e.g. `cover.png`." },
        generationPrompt: { type: ["string", "null"], description: "The prompt the file was generated with, if any." },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const file = p.file && typeof p.file === "object" ? (p.file as Params) : null;
      const url = str(p, "url");
      if (Boolean(file) === Boolean(url)) throw invalid("Give either file or url");
      const link = file ? str(file, "download_url", { required: true }) : url!;
      const projectId = uuid(p, "projectId", { required: true });
      // Before downloading anything: is the project this caller's?
      await service("access").assertProject(actor, projectId);
      const remote = await openRemoteFile(link);
      const mimeType = (file && str(file, "mime_type")) || remote.contentType;
      const name = str(p, "name", { max: 255 }) || (file && str(file, "file_name")) || nameFrom(link);
      try {
        return await service("media").upload(actor, {
          projectId, name, mimeType, body: remote.body, generationPrompt: str(p, "generationPrompt", { nullable: true }) ?? null,
        });
      } finally {
        remote.body.destroy();
      }
    },
  }),
];

function nameFrom(link: string): string {
  const last = new URL(link).pathname.split("/").pop() || "file";
  try {
    return decodeURIComponent(last).slice(0, 255);
  } catch {
    return last.slice(0, 255);
  }
}
