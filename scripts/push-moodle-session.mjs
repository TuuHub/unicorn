import { spawnSync } from "node:child_process";

// Gives your Worker a fresh Moodle session, read from an Okta login on this computer
// (`okta login <moodle url>`), as two of its secrets.
//
//   npm run moodle:push -- https://moodle.example.edu

const baseUrl = (process.argv[2] ?? process.env.MOODLE_BASE_URL)?.trim();
if (!baseUrl || !URL.canParse(baseUrl) || new URL(baseUrl).protocol !== "https:") {
  process.stderr.write("Pass your HTTPS Moodle URL or set MOODLE_BASE_URL. Example: npm run moodle:push -- https://moodle.example.edu\n");
  process.exit(1);
}

const cookies = spawnSync("okta", ["cookies", baseUrl, "--json"], { encoding: "utf8" });
if (cookies.status !== 0) {
  process.stderr.write(cookies.stderr || "Could not read the saved Okta session.\n");
  process.exit(cookies.status ?? 1);
}

const payload = JSON.parse(cookies.stdout);
const session = payload.cookies?.find(
  (cookie) => cookie.name === "MoodleSession" && new URL(baseUrl).hostname.endsWith(cookie.domain.replace(/^\./, "")),
);
if (!session?.value) {
  process.stderr.write(`No MoodleSession cookie found for ${baseUrl}. Run \`okta login ${baseUrl}\` first.\n`);
  process.exit(1);
}

const upload = spawnSync("npx", ["wrangler", "secret", "bulk"], {
  input: JSON.stringify({ MOODLE_BASE_URL: baseUrl, MOODLE_SESSION: session.value }),
  stdio: ["pipe", "inherit", "inherit"],
});
process.exit(upload.status ?? 1);
