export function sectionStart(body, name) {
  const heading = new RegExp(`^##\\s+${name}\\b[ \\t]*(.*)$`, "m").exec(body);
  if (!heading) return "";
  return heading[1].trim() || (/^\s*(\S.*)$/m.exec(body.slice(heading.index + heading[0].length))?.[1] ?? "");
}

export const movedIsNone = (body) => /^none\b/i.test(sectionStart(body, "Moved"));
