type NamedUser = { id: string; full_name: string };

function nameKey(name: string) {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function matchUserNames(users: NamedUser[], list: string) {
  const idsByName = new Map<string, string | null>();

  function indexName(name: string, id: string) {
    const previous = idsByName.get(name);
    idsByName.set(name, previous === undefined || previous === id ? id : null);
  }

  for (const user of users) {
    const name = nameKey(user.full_name);
    const parts = name.split(" ");
    if (parts.length < 2) continue;
    indexName(name, user.id);
    if (parts.length > 2) indexName(parts.slice(0, 2).join(" "), user.id);
  }

  const ids = new Set<string>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  const seen = new Set<string>();
  for (const line of list.split(/\r\n?|\n/)) {
    const key = nameKey(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const id = idsByName.get(key);
    if (id === undefined) missing.push(line.trim());
    else if (id === null) ambiguous.push(line.trim());
    else ids.add(id);
  }

  return { ids, missing, ambiguous };
}
