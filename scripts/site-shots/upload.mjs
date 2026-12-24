/** Sends a folder of <domain>.webp pictures to the site: node scripts/site-shots/upload.mjs <folder> */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { send } from "./send.mjs";

const folder = process.argv[2];
if (!folder) throw new Error("Name the folder with the pictures.");
const files = (await readdir(folder)).filter((name) => name.endsWith(".webp")).sort();
for (const name of files) {
  await send(name.slice(0, -5), (await readFile(path.join(folder, name))).toString("base64"));
  console.log(`sent ${name}`);
}
console.log(`${files.length} pictures sent`);
if (!files.length) process.exitCode = 1;
