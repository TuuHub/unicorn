// Exit codes a script or an agent can act on. The first six are the ones moodle, edstem and
// ontrack use (cli-kit); 75 is sysexits' "try again later".

export const EXIT = { failed: 1, usage: 2, auth: 3, not_found: 4, site: 5, waiting: 75, cancelled: 130 } as const;

export class CliError extends Error {
  constructor(
    readonly kind: keyof typeof EXIT,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}
