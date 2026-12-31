/** What a file's name says it is. Imports nothing: `api.ts` reaches this through `evidenceFiles.ts`, and `drive.ts` imports `api.ts`. */

export const extension = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

export const isMarkdown = (name: string): boolean => ['md', 'markdown', 'mdown', 'mkd'].includes(extension(name));
