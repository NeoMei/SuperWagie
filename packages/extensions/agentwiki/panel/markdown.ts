/**
 * Safe DOM-only Markdown renderer (zero innerHTML).
 * Renders headings, code fences, blockquotes, lists, horizontal rules,
 * inline code, strong/emphasis, and http(s) links via an explicit click handler.
 */

function appendInline(parent: HTMLElement, text: string, onOpenUrl?: (url: string) => void): void {
  const tokenPattern = /(`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > cursor) {
      parent.append(document.createTextNode(text.slice(cursor, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.append(code);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.append(strong);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const em = document.createElement('em');
      em.textContent = token.slice(1, -1);
      parent.append(em);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        const anchor = document.createElement('a');
        anchor.href = '#';
        anchor.textContent = linkMatch[1];
        anchor.className = 'md-link';
        const href = linkMatch[2];
        anchor.addEventListener('click', (event) => {
          event.preventDefault();
          onOpenUrl?.(href);
        });
        parent.append(anchor);
      } else {
        parent.append(document.createTextNode(token));
      }
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) {
    parent.append(document.createTextNode(text.slice(cursor)));
  }
}

export function renderMarkdownToDom(
  markdown: string,
  onOpenUrl?: (url: string) => void,
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      const pre = document.createElement('pre');
      pre.className = 'md-pre';
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.append(code);
      fragment.append(pre);
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      const hr = document.createElement('hr');
      hr.className = 'md-hr';
      fragment.append(hr);
      index += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(6, headingMatch[1].length);
      const heading = document.createElement(level === 1 ? 'h2' : level === 2 ? 'h3' : 'h4');
      heading.className = `md-h md-h${level}`;
      appendInline(heading, headingMatch[2], onOpenUrl);
      fragment.append(heading);
      index += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        quoteLines.push(lines[index].trim().replace(/^>\s?/, ''));
        index += 1;
      }
      const quote = document.createElement('blockquote');
      quote.className = 'md-quote';
      appendInline(quote, quoteLines.join(' '), onOpenUrl);
      fragment.append(quote);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const ul = document.createElement('ul');
      ul.className = 'md-list';
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        const li = document.createElement('li');
        appendInline(li, lines[index].replace(/^\s*[-*+]\s+/, ''), onOpenUrl);
        ul.append(li);
        index += 1;
      }
      fragment.append(ul);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const ol = document.createElement('ol');
      ol.className = 'md-list';
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        const li = document.createElement('li');
        appendInline(li, lines[index].replace(/^\s*\d+\.\s+/, ''), onOpenUrl);
        ol.append(li);
        index += 1;
      }
      fragment.append(ol);
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines: string[] = [];
    while (
      index < lines.length
      && lines[index].trim() !== ''
      && !lines[index].trim().startsWith('```')
      && !lines[index].trim().startsWith('#')
      && !lines[index].trim().startsWith('>')
      && !/^[-*+]\s+/.test(lines[index].trim())
      && !/^\d+\.\s+/.test(lines[index].trim())
    ) {
      paraLines.push(lines[index].trim());
      index += 1;
    }
    const p = document.createElement('p');
    p.className = 'md-p';
    appendInline(p, paraLines.join(' '), onOpenUrl);
    fragment.append(p);
  }

  return fragment;
}
