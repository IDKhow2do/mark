/** 截图、钉图和附件共用。系统接口用原路径，只有给 Image / Canvas 时才转 URL。 */
export function imageURL(path: string): string {
  const local = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path) ? path.replace(/\\/g, "/") : path;
  const drive = /^[A-Za-z]:\//.test(local);
  const escaped = local.split("/").map((part, i) => drive && !i ? part : encodeURIComponent(part)).join("/");
  return (drive ? "file:///" : local.startsWith("//") ? "file:" : "file://") + escaped;
}

export const imageName = (path: string) => path.split(/[\\/]/).pop()!;
