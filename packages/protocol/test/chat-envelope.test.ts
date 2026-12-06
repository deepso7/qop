import { ed25519 } from "@noble/curves/ed25519.js";
import { expect, it, vi } from "vitest";

import {
  createChatCipher,
  inspectChatEnvelope,
  MAX_CHAT_ENVELOPE_BYTES,
} from "../src/chat-envelope.ts";
import { encodeFrame, MAX_CHAT_PAYLOAD_BYTES } from "../src/chat-wire.ts";

const frame = {
  fromHandle: "alice",
  id: "c56a4180-65aa-42ec-a945-5fd21dec0538",
  sentAt: 1,
  text: "a secret message",
  v: 1 as const,
};

const device = (tag: number) => {
  const seed = new Uint8Array(32).fill(tag);

  return { cipher: createChatCipher(seed), key: ed25519.getPublicKey(seed) };
};

const alice = device(1);
const bob = device(2);
const bobLaptop = device(3);
const aliceLaptop = device(4);

it("seals independent copies for the recipient and the sender's other devices", async () => {
  const targets = [bob, bobLaptop, aliceLaptop];

  const copies = await Promise.all(
    targets.map(({ key }) => alice.cipher.seal(frame, key))
  );

  await Promise.all(
    targets.map(async (target, index) => {
      const envelope = copies[index];

      if (!envelope) {
        throw new Error("Missing envelope");
      }

      await expect(target.cipher.open(envelope, alice.key)).resolves.toEqual(
        frame
      );
      const wrongDevice = target === bob ? bobLaptop : bob;
      await expect(
        wrongDevice.cipher.open(envelope, alice.key)
      ).rejects.toThrow();
      expect(new TextDecoder().decode(envelope)).not.toContain(frame.text);
    })
  );
});

it("rejects wrong signers, tampering, plaintext, invalid keys, and malformed envelopes", async () => {
  const envelope = await alice.cipher.seal(frame, bob.key);
  const inspected = inspectChatEnvelope(envelope);
  expect(inspected.sender).toEqual(alice.key);
  expect(inspected.recipient).toEqual(bob.key);
  await expect(bob.cipher.open(envelope, bob.key)).rejects.toThrow();

  const tamper = (index: number) => {
    const changed = new Uint8Array(envelope);
    changed[index] = ((changed[index] ?? 0) + 1) % 256;

    return changed;
  };

  const invalid = [
    tamper(0),
    tamper(1),
    tamper(33),
    tamper(65),
    tamper(97),
    tamper(envelope.length - 1),
    envelope.subarray(0, 100),
    new Uint8Array(MAX_CHAT_ENVELOPE_BYTES + 1),
    encodeFrame(frame),
  ];

  await Promise.all(
    invalid.map((bytes) =>
      expect(bob.cipher.open(bytes, alice.key)).rejects.toThrow()
    )
  );

  await expect(alice.cipher.seal(frame, new Uint8Array(32))).rejects.toThrow(
    "Invalid recipient device key"
  );
  await expect(alice.cipher.seal(frame, new Uint8Array(16))).rejects.toThrow(
    "Invalid recipient device key"
  );
  await expect(bob.cipher.open(envelope, new Uint8Array(16))).rejects.toThrow(
    "Chat envelope does not authenticate these devices"
  );
});

it("pins the 177-byte envelope wire overhead and field byte offsets", async () => {
  // Version (1) + sender (32) + recipient (32) + HPKE enc (32) + AEAD tag (16) + Ed25519 sig (64).
  const expectedOverhead = 1 + 32 + 32 + 32 + 16 + 64;
  expect(expectedOverhead).toBe(177);
  expect(MAX_CHAT_ENVELOPE_BYTES - MAX_CHAT_PAYLOAD_BYTES).toBe(
    expectedOverhead
  );

  const plaintext = encodeFrame(frame);
  const envelope = await alice.cipher.seal(frame, bob.key);

  expect(envelope.length).toBe(plaintext.length + expectedOverhead);
  expect(envelope[0]).toBe(1);
  expect(envelope.subarray(1, 33)).toEqual(alice.key);
  expect(envelope.subarray(33, 65)).toEqual(bob.key);
});

it("does not require Web Crypto beyond secure random bytes", async () => {
  vi.stubGlobal("crypto", {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  });

  try {
    const freshAlice = device(11);
    const freshBob = device(12);
    const envelope = await freshAlice.cipher.seal(frame, freshBob.key);
    await expect(
      freshBob.cipher.open(envelope, freshAlice.key)
    ).resolves.toEqual(frame);
  } finally {
    vi.unstubAllGlobals();
  }
});
