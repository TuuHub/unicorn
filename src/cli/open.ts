import { spawn } from "node:child_process";

import { CliError } from "@bunizao/cli-kit/errors";

/** Open an https address in the person's default browser. The address is never passed to a shell. */
export function openSystemBrowser(url: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!/^https:\/\//.test(url)) return Promise.reject(new CliError("usage", "Only https:// addresses are opened."));
  const [command, args] = platform === "darwin" ? ["open", [url]] : platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
    child.once("error", () => reject(new CliError("unexpected", `Could not open a browser. The address is ${url}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
