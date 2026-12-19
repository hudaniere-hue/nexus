// Lecture et édition ont les mêmes limites. On garde le texte exact des propriétés
// et du lien ajoutés par NEXUS, y compris si Obsidian a réordonné les propriétés.
export function splitNexusNote(text) {
  const block = /^\uFEFF?---\r?\n([\s\S]{1,8192}?)\r?\n---(?:\r?\n|$)(?:\r?\n)?/.exec(text);
  const props = block?.[1] || '';
  const known =
    /^projet:[ \t]*["']?[\w-]+["']?[ \t]*\r?$/m.test(props) &&
    /^origine:[ \t]*\S+/m.test(props) &&
    /^creation:[ \t]*\S+/m.test(props);
  const link =
    /\r?\n(?:\r?\n)?---\r?\n\[Revenir au projet dans NEXUS\]\(http:\/\/127\.0\.0\.1:\d+\/#\/projets\/[\w-]+\)[ \t]*(?:\r?\n|$)/;
  if (!known || (!/^nexus-id:[ \t]*["']?[\da-f-]{32,36}["']?[ \t]*\r?$/m.test(props) && !link.test(text)))
    return text.startsWith('\uFEFF')
      ? { prefix: '\uFEFF', body: text.slice(1), suffix: '' }
      : { prefix: '', body: text, suffix: '' };
  const prefix = block[0],
    content = text.slice(prefix.length);
  const match = link.exec(content);
  if (!match) return { prefix, body: content, suffix: '' };
  // Une modification externe peut apparaître sous le lien d’origine.
  const tail = content.slice(match.index + match[0].length);
  const gap = tail ? (content.includes('\r\n') ? '\r\n' : '\n') : '';
  return { prefix, body: content.slice(0, match.index) + gap + tail, suffix: match[0] };
}
export function noteBody(text) {
  return splitNexusNote(text).body.trim();
}
