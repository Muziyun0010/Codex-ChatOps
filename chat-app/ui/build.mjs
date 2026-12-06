import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("./app.js", import.meta.url))],
  bundle: true,
  write: false,
  minify: true,
  format: "iife",
  target: "es2022",
});

const template = await readFile(new URL("./index.html", import.meta.url), "utf8");
const fileIcons = await readFile(new URL("./file-icons.svg", import.meta.url), "utf8");
const avatarBase64 = (await readFile(new URL("./default-avatar.webp", import.meta.url))).toString("base64");
const avatarUri = `data:image/webp;base64,${avatarBase64}`;
const script = outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = template
  .replace("<!-- file-type-icons -->", () => fileIcons)
  .replace("__DEFAULT_AVATAR__", () => avatarUri)
  .replace("<!-- app-bundle -->", () => "<script>\n" + script + "\n</script>");
const dist = new URL("../dist/", import.meta.url);
await mkdir(dist, { recursive: true });
const temporary = new URL("chat-app-" + process.pid + ".tmp", dist);
try {
  await writeFile(temporary, html, "utf8");
  await rename(temporary, new URL("chat-app.html", dist));
} finally {
  await rm(temporary, { force: true });
}
