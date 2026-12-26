export function documentTitle(source) {
  const heading = /^#[ \t]+(.+)$/m.exec(source)?.[1].trim();
  return heading ? [...heading.slice(0, 160)].slice(0, 80).join("") : "未命名文档";
}
