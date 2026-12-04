import { desc, eq } from "drizzle-orm";
import type { ListedTableState } from "@elektro/shared";
import { db } from "../db/index.js";
import { referenceTables, referenceTableVersions } from "../db/schema/content.js";

/** Every reference table with its newest version's status and its live verified version (plan §2.3). */
export async function listTableStates(): Promise<ListedTableState[]> {
  const rows = await db()
    .select({ key: referenceTables.key, version: referenceTableVersions.version, status: referenceTableVersions.status })
    .from(referenceTableVersions)
    .innerJoin(referenceTables, eq(referenceTableVersions.tableId, referenceTables.id))
    .orderBy(referenceTables.key, desc(referenceTableVersions.version));

  const byKey = new Map<string, typeof rows>();
  for (const row of rows) byKey.set(row.key, [...(byKey.get(row.key) ?? []), row]);
  return [...byKey.entries()].map(([key, versions]) => ({
    key,
    latest: { status: versions[0]!.status },
    liveVersion: versions.find((v) => v.status === "verified")?.version ?? null,
  }));
}
