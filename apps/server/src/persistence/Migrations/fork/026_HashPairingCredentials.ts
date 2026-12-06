import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { hashPairingCredential, PAIRING_CREDENTIAL_HASH_PREFIX } from "../../AuthPairingLinks.ts";

// Pairing codes were stored as typed; keep only their digests, spent or not.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: string; readonly credential: string }>`
    SELECT id, credential FROM auth_pairing_links
    WHERE credential NOT LIKE ${`${PAIRING_CREDENTIAL_HASH_PREFIX}%`}
  `;
  for (const row of rows) {
    yield* sql`
      UPDATE auth_pairing_links
      SET credential = ${hashPairingCredential(row.credential)}
      WHERE id = ${row.id}
    `;
  }
});
