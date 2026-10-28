import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

// CommonMark does not recognize emphasis delimiters next to some Japanese
// punctuation (for example, **「重要」**). Recover unmatched strong markers
// from text nodes while leaving code blocks and already-parsed Markdown alone.
function remarkJapaneseStrong() {
  return (tree: any) => {
    const visit = (parent: any) => {
      if (!Array.isArray(parent.children)) return;
      const children: any[] = [];
      for (const child of parent.children) {
        if (child.type !== "text" || typeof child.value !== "string") {
          visit(child);
          children.push(child);
          continue;
        }
        const value = child.value;
        let cursor = 0;
        let matched = false;
        while (cursor < value.length) {
          const start = value.indexOf("**", cursor);
          if (start < 0) break;
          const end = value.indexOf("**", start + 2);
          if (end < 0) break;
          if (start > cursor) children.push({ type: "text", value: value.slice(cursor, start) });
          children.push({ type: "strong", children: [{ type: "text", value: value.slice(start + 2, end) }] });
          cursor = end + 2;
          matched = true;
        }
        if (matched && cursor < value.length) children.push({ type: "text", value: value.slice(cursor) });
        else if (!matched) children.push(child);
      }
      parent.children = children;
    };
    visit(tree);
  };
}

export default function ChatMarkdown({ children }: { children: string }) {
  return (
    <div className="chat-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkJapaneseStrong]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          ),
          table: ({ children }) => (
            <div className="chat-markdown-table"><table>{children}</table></div>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
