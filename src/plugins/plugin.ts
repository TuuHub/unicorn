import type { PulledFile } from "../kernel/item-files";
import type { ItemInput } from "../kernel/types";

export interface Plugin {
  readonly id: string;
  pull(): Promise<ItemInput[]>;
  // Kinds the last pull listed in full. The cycle archives this source's items of those kinds
  // that the pull left out, because the source no longer lists them (handed in, unenrolled).
  complete?(): string[];
  // Attached files fetched during the last pull (e.g. Moodle assignment spec files), stored
  // with SHA-256 content-hash versions alongside their parent items.
  files?(): PulledFile[];
}
