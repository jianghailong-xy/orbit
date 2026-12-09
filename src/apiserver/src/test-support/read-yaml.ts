/**
 * The YAML subset the deploy kits' manifests are written in (runner-pod.yaml.example, the Drive plugin's
 * NetworkPolicy): block mappings and sequences, flow sequences of plain scalars, the empty mapping `{}`, quoted
 * strings, integers (a leading zero is octal, as Kubernetes' YAML 1.1 parser reads `0444`), booleans, and
 * whole-line comments.
 */
export function readYaml(text: string): unknown {
  const lines = text
    .split('\n')
    .map((raw) => ({ indent: raw.length - raw.trimStart().length, body: raw.trim() }))
    .filter((line) => line.body !== '' && !line.body.startsWith('#'));
  let at = 0;
  const scalar = (value: string): unknown => {
    if (value.startsWith('[') && value.endsWith(']')) {
      return value.slice(1, -1).split(',').map((item) => scalar(item.trim()));
    }
    if (value === '{}') return {};
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) return value.slice(1, -1);
    if (value === 'true' || value === 'false') return value === 'true';
    if (/^0[0-7]+$/.test(value)) return parseInt(value, 8);
    if (/^-?[0-9]+$/.test(value)) return Number(value);
    return value;
  };
  const block = (indent: number): unknown => {
    if (lines[at].body.startsWith('- ')) {
      const list: unknown[] = [];
      while (at < lines.length && lines[at].indent === indent && lines[at].body.startsWith('- ')) {
        const first = lines[at];
        const rest = first.body.slice(2);
        if (!rest.includes(': ') && !rest.endsWith(':')) {
          list.push(scalar(rest));
          at += 1;
          continue;
        }
        // A mapping item: its keys line up two columns in, the first on the dash's line.
        lines[at] = { indent: indent + 2, body: rest };
        list.push(block(indent + 2));
      }
      return list;
    }
    const map: Record<string, unknown> = {};
    while (at < lines.length && lines[at].indent === indent && !lines[at].body.startsWith('- ')) {
      const { body } = lines[at];
      const colon = body.indexOf(':');
      const key = body.slice(0, colon);
      const value = body.slice(colon + 1).trim();
      at += 1;
      map[key] = value === '' ? block(lines[at].indent) : scalar(value);
    }
    return map;
  };
  return block(0);
}
