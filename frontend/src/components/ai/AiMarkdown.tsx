import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface AiMarkdownProps {
  content: string;
}

export const AiMarkdown: React.FC<AiMarkdownProps> = ({ content }) => (
  <div className="space-y-1.5 text-[13px] leading-relaxed break-words">
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        h1: ({ children }) => (
          <h1 className="text-sm font-bold text-slate-900 dark:text-white mt-2 first:mt-0">
            {children}
          </h1>
        ),
        h2: ({ children }) => (
          <h2 className="text-[13px] font-bold text-slate-900 dark:text-white mt-2 first:mt-0">
            {children}
          </h2>
        ),
        h3: ({ children }) => (
          <h3 className="text-[13px] font-semibold text-slate-900 dark:text-white mt-1.5 first:mt-0">
            {children}
          </h3>
        ),
        p: ({ children }) => <p className="leading-relaxed">{children}</p>,
        strong: ({ children }) => (
          <strong className="font-semibold text-slate-900 dark:text-white">
            {children}
          </strong>
        ),
        ul: ({ children }) => (
          <ul className="list-disc pl-4 space-y-1 my-1">{children}</ul>
        ),
        ol: ({ children }) => (
          <ol className="list-decimal pl-4 space-y-1 my-1">{children}</ol>
        ),
        li: ({ children }) => <li className="leading-relaxed">{children}</li>,
        blockquote: ({ children }) => (
          <blockquote className="border-l-2 border-indigo-400 pl-2.5 my-1.5 text-slate-600 dark:text-neutral-400 italic">
            {children}
          </blockquote>
        ),
        a: ({ href, children }) => (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 dark:text-indigo-400 underline underline-offset-2 hover:text-indigo-500"
          >
            {children}
          </a>
        ),
        hr: () => (
          <hr className="my-2 border-slate-200 dark:border-neutral-700" />
        ),
        pre: ({ children }) => (
          <pre className="my-1.5 rounded-lg bg-slate-900 dark:bg-neutral-950 text-slate-100 p-2.5 text-[11px] font-mono overflow-x-auto leading-relaxed">
            {children}
          </pre>
        ),
        code: ({ className, children }) => {
          const isBlock = Boolean(className);
          return isBlock ? (
            <code className={className}>{children}</code>
          ) : (
            <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-neutral-700/80 font-mono text-[11px] text-slate-800 dark:text-neutral-100">
              {children}
            </code>
          );
        },
        table: ({ children }) => (
          <div className="my-1.5 overflow-x-auto">
            <table className="w-full border-collapse text-xs">{children}</table>
          </div>
        ),
        th: ({ children }) => (
          <th className="border border-slate-200 dark:border-neutral-700 bg-slate-100 dark:bg-neutral-800 px-2 py-1 text-left font-semibold">
            {children}
          </th>
        ),
        td: ({ children }) => (
          <td className="border border-slate-200 dark:border-neutral-700 px-2 py-1">
            {children}
          </td>
        ),
      }}
    >
      {content}
    </ReactMarkdown>
  </div>
);
