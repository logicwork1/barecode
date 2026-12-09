'use strict';
// Render the coding-oriented Markdown subset without interpreting HTML or loading URLs.
function renderReply(text) {
  const root = document.createElement('div');
  root.className = 'entry-text reply-markdown';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const fences = /^\s*(`{3,}|~{3,})([^`]*)$/;
  const addInline = (parent, value) => {
    for (const piece of value.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)) {
      if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) {
        const code = document.createElement('code'); code.textContent = piece.slice(1, -1); parent.append(code);
      } else if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) {
        const strong = document.createElement('strong'); strong.textContent = piece.slice(2, -2); parent.append(strong);
      } else parent.append(document.createTextNode(piece));
    }
  };
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim()) { i++; continue; }
    const fence = fences.exec(lines[i]);
    if (fence) {
      const body = [];
      const mark = fence[1];
      i++;
      while (i < lines.length) {
        const candidate = lines[i++];
        if (candidate.trim().startsWith(mark) && candidate.trim().split('').every(c => c === mark[0])) break;
        body.push(candidate);
      }
      const wrapper = document.createElement('div'); wrapper.className = 'reply-code';
      const label = document.createElement('span'); label.textContent = fence[2].trim().slice(0, 32) || 'code';
      const pre = document.createElement('pre'); const code = document.createElement('code'); code.textContent = body.join('\n');
      pre.append(code); wrapper.append(label, pre); root.append(wrapper);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(lines[i]);
    if (heading) {
      const h = document.createElement(`h${Math.min(heading[1].length + 1, 6)}`);
      addInline(h, heading[2]); root.append(h); i++; continue;
    }
    const marker = /^\s*(?:([-*+])|(\d+[.)]))\s+(.+)$/;
    let bullet = marker.exec(lines[i]);
    if (bullet) {
      const ordered = !!bullet[2];
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (bullet && !!bullet[2] === ordered) {
        const item = document.createElement('li'); addInline(item, bullet[3]); list.append(item);
        bullet = marker.exec(lines[++i] || '');
      }
      root.append(list); continue;
    }
    if (/^>\s?/.test(lines[i])) {
      const quote = document.createElement('blockquote');
      addInline(quote, lines[i++].replace(/^>\s?/, '')); root.append(quote); continue;
    }
    const paragraph = document.createElement('p');
    addInline(paragraph, lines[i++]);
    while (i < lines.length && lines[i].trim() && !fences.test(lines[i]) && !marker.test(lines[i]) && !/^(?:#{1,6}\s|>)/.test(lines[i])) {
      paragraph.append(document.createElement('br')); addInline(paragraph, lines[i++]);
    }
    root.append(paragraph);
  }
  return root;
}
