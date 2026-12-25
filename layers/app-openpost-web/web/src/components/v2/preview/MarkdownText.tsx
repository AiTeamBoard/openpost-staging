import * as React from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MediaPublicationContext, useMediaViewer } from "../media/context";

/** Render untrusted post text without executing HTML or unsafe links. */
export function MarkdownText({ text, preserveLineBreaks = false }: { text: string; preserveLineBreaks?: boolean }) {
  const viewer = useMediaViewer();
  const publication = React.useContext(MediaPublicationContext);
  return (
    <div className={`break-words [&>*+*]:mt-3 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:text-xl [&_h2]:font-bold [&_h3]:text-lg [&_h3]:font-bold [&_h4]:font-bold [&_a]:text-indigo-700 [&_a]:underline [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-6 [&_ol]:pl-6 [&_blockquote]:border-l-4 [&_blockquote]:border-slate-300 [&_blockquote]:pl-3 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-slate-100 [&_pre]:p-3 [&_code]:rounded [&_code]:bg-slate-100 [&_code]:px-1 [&_table]:block [&_table]:overflow-x-auto [&_th]:border [&_th]:p-1 [&_td]:border [&_td]:p-1 ${preserveLineBreaks ? "[&_p]:whitespace-pre-line [&_li]:whitespace-pre-line" : ""}`}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          img: ({ src, alt, className, ...props }) => {
            if (!src || !viewer) return <img src={src} alt={alt} className={className} {...props} />;
            return (
              <img
                src={src}
                alt={alt}
                className={`cursor-zoom-in rounded ${className ?? ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  viewer.openMedia({
                    items: [{ url: src, kind: "image", name: alt || undefined }],
                    index: 0,
                    publication,
                  });
                }}
                {...props}
              />
            );
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
