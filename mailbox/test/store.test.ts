import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { decodeBase64, encodeMailboxResponseV1 } from "@qop/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { openMailboxStore, PUSH_TARGET_TTL_MS } from "../src/store.ts";

const tempDirs: string[] = [];

const makeTempDir = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "qop-mailbox-store-"));
  tempDirs.push(dir);

  return dir;
};

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true }))
  );
});

const aliceKey = `0x${"11".repeat(32)}`;
const bobKey = `0x${"22".repeat(32)}`;
const carolKey = `0x${"33".repeat(32)}`;
const aliceQid = "1";

describe("mailbox store", () => {
  it("deposits idempotently, fetches FIFO, and deletes only on matching recipient ack", async () => {
    const dir = await makeTempDir();
    const store = await Effect.runPromise(openMailboxStore(dir));

    try {
      const env1 = Uint8Array.from([1, 2, 3, 4]);
      const env2 = Uint8Array.from([5, 6, 7, 8]);
      const id1 = "c56a4180-65aa-42ec-a945-5fd21dec0538";
      const id2 = "d56a4180-65aa-42ec-a945-5fd21dec0538";

      const first = await Effect.runPromise(
        store.deposit(
          [
            {
              envelope: env1,
              id: id1,
              recipientDeviceKey: bobKey,
              senderDeviceKey: aliceKey,
              senderQid: aliceQid,
            },
            {
              envelope: env2,
              id: id2,
              recipientDeviceKey: bobKey,
              senderDeviceKey: aliceKey,
              senderQid: aliceQid,
            },
          ],
          1000
        )
      );

      expect(first.items).toEqual([
        { id: id1, recipientDeviceKey: bobKey },
        { id: id2, recipientDeviceKey: bobKey },
      ]);
      expect([...first.insertedRecipients]).toEqual([bobKey]);

      // Retrying with newly-sealed HPKE bytes keeps the first envelope idempotently.
      const reSealed = await Effect.runPromise(
        store.deposit(
          [
            {
              envelope: Uint8Array.from([9, 9, 9, 9]),
              id: id1,
              recipientDeviceKey: bobKey,
              senderDeviceKey: aliceKey,
              senderQid: aliceQid,
            },
          ],
          1010
        )
      );

      expect(reSealed.items).toEqual([{ id: id1, recipientDeviceKey: bobKey }]);
      // Idempotent retries insert nothing, so they must not trigger push alerts.
      expect(reSealed.insertedRecipients.size).toBe(0);

      const fetched = await Effect.runPromise(
        store.fetch(bobKey, 10, 128 * 1024, 1020)
      );

      expect(fetched.hasMore).toBe(false);
      expect(fetched.items).toHaveLength(2);
      expect(fetched.items[0]?.id).toBe(id1);
      expect(decodeBase64(fetched.items[0]?.envelope ?? "")).toEqual(env1);
      expect(fetched.items[1]?.id).toBe(id2);

      // Carol cannot ack Bob's envelopes.
      expect(
        await Effect.runPromise(
          store.ack(carolKey, [fetched.items[0]?.seq ?? 0])
        )
      ).toBe(0);

      // Bob acks both.
      expect(
        await Effect.runPromise(
          store.ack(
            bobKey,
            fetched.items.map((item) => item.seq)
          )
        )
      ).toBe(2);

      const afterAck = await Effect.runPromise(
        store.fetch(bobKey, 10, 128 * 1024, 1030)
      );

      expect(afterAck.items).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("enforces quotas, expires old envelopes, and packs pages within exact byte budget", async () => {
    const dir = await makeTempDir();

    const store = await Effect.runPromise(
      openMailboxStore(dir, {
        maxEnvelopesPerRecipient: 3,
        maxEnvelopesPerSender: 2,
        ttlMs: 1000,
      })
    );

    try {
      const makeRecord = (
        id: string,
        senderQid = aliceQid,
        senderDeviceKey = aliceKey
      ) => ({
        envelope: new Uint8Array(64).fill(7),
        id,
        recipientDeviceKey: bobKey,
        senderDeviceKey,
        senderQid,
      });

      await Effect.runPromise(
        store.deposit(
          [
            makeRecord("11111111-1111-4111-8111-111111111111"),
            makeRecord("22222222-2222-4222-8222-222222222222"),
          ],
          100
        )
      );

      // Sender quota blocks Alice's 3rd envelope while leaving room for Carol.
      const senderOver = await Effect.runPromise(
        store
          .deposit([makeRecord("33333333-3333-4333-8333-333333333333")], 200)
          .pipe(Effect.result)
      );

      expect(senderOver._tag).toBe("Failure");

      if (senderOver._tag === "Failure") {
        expect(senderOver.failure.operation).toBe("quota");
      }

      // A full secondary device queue must not roll back another device in the same batch.
      const bobSecondKey = `0x${"44".repeat(32)}`;

      const partial = await Effect.runPromise(
        store.deposit(
          [
            makeRecord("33333333-3333-4333-8333-333333333333"),
            {
              ...makeRecord("33333333-3333-4333-8333-333333333333"),
              recipientDeviceKey: bobSecondKey,
            },
          ],
          200
        )
      );

      expect([...partial.insertedRecipients]).toEqual([bobSecondKey]);
      expect(partial.items).toEqual([
        {
          id: "33333333-3333-4333-8333-333333333333",
          recipientDeviceKey: bobSecondKey,
        },
      ]);

      // Carol can still deposit into the reserved headroom.
      await Effect.runPromise(
        store.deposit(
          [makeRecord("44444444-4444-4444-8444-444444444444", "2", carolKey)],
          200
        )
      );

      // Fetch with exact byte budget for 2 items: must split cleanly and encode within budget.
      const allThree = await Effect.runPromise(
        store.fetch(bobKey, 10, 128 * 1024, 300)
      );

      const twoBytes = await Effect.runPromise(
        encodeMailboxResponseV1({
          hasMore: false,
          items: allThree.items.slice(0, 2),
          type: "messages",
          v: 1,
        })
      );

      const capped = await Effect.runPromise(
        store.fetch(bobKey, 10, twoBytes.byteLength, 300)
      );

      expect(capped.hasMore).toBe(true);
      expect(capped.items).toHaveLength(2);

      const encodedCapped = await Effect.runPromise(
        encodeMailboxResponseV1({
          hasMore: capped.hasMore,
          items: capped.items,
          type: "messages",
          v: 1,
        })
      );

      expect(encodedCapped.byteLength).toBeLessThanOrEqual(twoBytes.byteLength);

      // Expired rows are hidden on fetch and reclaimed on next deposit.
      const expiredFetch = await Effect.runPromise(
        store.fetch(bobKey, 10, 128 * 1024, 1200)
      );

      expect(expiredFetch.items).toHaveLength(0);

      const afterExpiry = await Effect.runPromise(
        store.deposit(
          [makeRecord("33333333-3333-4333-8333-333333333333")],
          1200
        )
      );

      expect(afterExpiry.items).toEqual([
        {
          id: "33333333-3333-4333-8333-333333333333",
          recipientDeviceKey: bobKey,
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("migrates v1 databases and manages expiring push targets safely", async () => {
    const dir = await makeTempDir();
    const v1 = new DatabaseSync(path.join(dir, "mailbox.db"));

    v1.exec(`
      CREATE TABLE envelopes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_device_key TEXT NOT NULL,
        sender_device_key TEXT NOT NULL,
        sender_qid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        envelope BLOB NOT NULL,
        stored_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        UNIQUE (recipient_device_key, sender_device_key, message_id)
      ) STRICT;
      INSERT INTO envelopes VALUES
        (1, '${bobKey}', '${aliceKey}', '1', 'c56a4180-65aa-42ec-a945-5fd21dec0538', x'01020304', 0, 5000);
      PRAGMA user_version = 1;
    `);
    v1.close();

    const apnsToken = "AB".repeat(32);
    const store = await Effect.runPromise(openMailboxStore(dir));
    const run = Effect.runPromise;

    try {
      // v1 envelopes survive the migration.
      expect(await run(store.hasPendingEnvelopes(bobKey, 1000))).toBe(true);
      expect(await run(store.hasPendingEnvelopes(bobKey, 5000))).toBe(false);
      expect(await run(store.hasPendingEnvelopes(carolKey, 1000))).toBe(false);

      await run(
        store.registerPush(bobKey, { platform: "apns", token: apnsToken }, 0)
      );

      expect(await run(store.pushTarget(bobKey, 1))).toEqual({
        platform: "apns",
        token: apnsToken.toLowerCase(),
      });

      // Bob re-registers on FCM; a late APNs "unregistered" for the old token is a no-op.
      await run(
        store.registerPush(bobKey, { platform: "fcm", token: "Fcm:Tok" }, 10)
      );
      await run(
        store.removePush(bobKey, { platform: "apns", token: apnsToken })
      );
      await run(
        store.removePush(bobKey, { platform: "fcm", token: "fcm:tok" })
      );

      expect(await run(store.pushTarget(bobKey, 20))).toEqual({
        platform: "fcm",
        token: "Fcm:Tok",
      });

      await run(
        store.removePush(bobKey, { platform: "fcm", token: "Fcm:Tok" })
      );
      expect(await run(store.pushTarget(bobKey, 20))).toBeUndefined();

      // Mixed-case APNs tokens match their normalized row.
      await run(
        store.registerPush(carolKey, { platform: "apns", token: apnsToken }, 0)
      );
      await run(
        store.removePush(carolKey, {
          platform: "apns",
          token: apnsToken.toLowerCase(),
        })
      );
      expect(await run(store.pushTarget(carolKey, 1))).toBeUndefined();

      await run(
        store.registerPush(aliceKey, { platform: "fcm", token: "a" }, 0)
      );
      await run(store.unregisterPush(aliceKey));
      expect(await run(store.pushTarget(aliceKey, 1))).toBeUndefined();

      // Targets expire after the TTL and are reclaimed by pruneExpired.
      await run(
        store.registerPush(aliceKey, { platform: "fcm", token: "a" }, 0)
      );
      expect(
        await run(store.pushTarget(aliceKey, PUSH_TARGET_TTL_MS - 1))
      ).toBeDefined();
      expect(
        await run(store.pushTarget(aliceKey, PUSH_TARGET_TTL_MS))
      ).toBeUndefined();
    } finally {
      store.close();
    }

    // Registrations persist across reopen until pruned.
    const reopened = await Effect.runPromise(openMailboxStore(dir));

    try {
      expect(await run(reopened.pushTarget(aliceKey, 1))).toEqual({
        platform: "fcm",
        token: "a",
      });

      await run(reopened.pruneExpired(PUSH_TARGET_TTL_MS));

      const raw = new DatabaseSync(path.join(dir, "mailbox.db"));
      const count = raw.prepare("SELECT COUNT(*) AS n FROM push_targets").get();
      const version = raw.prepare("PRAGMA user_version").get();
      raw.close();

      expect(count?.n).toBe(0);
      expect(version?.user_version).toBe(2);
    } finally {
      reopened.close();
    }
  });
});
