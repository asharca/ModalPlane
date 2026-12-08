import assert from "node:assert/strict";
import test from "node:test";
import { canonicalJson, fingerprint } from "../../packages/core/src/fingerprint.ts";
import {
  assertOwnedReadyAsset,
  cancellationTarget,
  isTerminal,
  mayTransition,
  validateFilename,
  validateInputs,
} from "../../packages/core/src/policy.ts";

const audioSlot = {
  name: "audio",
  label: "音频",
  type: "asset",
  required: true,
  maxItems: 1,
  mimeTypes: ["audio/wav"],
  maxBytes: 100,
};
const deployment = { operation: "audio.transcribe", inputs: [audioSlot] };
const multi = {
  operation: "image.describe",
  inputs: [
    {
      name: "images",
      label: "图片",
      type: "asset",
      required: true,
      maxItems: 2,
      mimeTypes: ["audio/wav"],
      maxBytes: 100,
    },
    { name: "prompt", label: "提示", type: "text", required: false, maxChars: 50 },
  ],
};
const asset = { id: "a", ownerId: "alice", status: "ready", mimeType: "audio/wav", byteSize: 50 };
test("queue may transition to running", () =>
  assert.equal(mayTransition("queued", "running"), true));
test("success cannot be overwritten by a late failure", () =>
  assert.equal(mayTransition("succeeded", "failed"), false));
test("all terminal states have no outgoing edges", () => {
  for (const state of ["succeeded", "failed", "canceled"]) assert.equal(isTerminal(state), true);
});
test("queued work is safely cancelable without remote cancellation", () =>
  assert.equal(cancellationTarget("queued", false), "canceled"));
test("unsupported running cancellation is rejected", () =>
  assert.throws(() => cancellationTarget("running", false), { code: "CANCEL_NOT_SUPPORTED" }));
test("running cancel is only requested, not immediately canceled", () =>
  assert.equal(cancellationTarget("running", true), "cancel_requested"));
test("repeat cancellation is idempotent", () =>
  assert.equal(cancellationTarget("cancel_requested", true), "cancel_requested"));
test("normal unicode filename is accepted", () =>
  assert.equal(validateFilename("会议记录.wav"), "会议记录.wav"));
test("path traversal and control characters are rejected", () => {
  for (const value of ["../a", "a/b", "a\\b", "a\n.txt", "..", ""])
    assert.throws(() => validateFilename(value));
});
test("asset ownership is mandatory", () =>
  assert.throws(() => assertOwnedReadyAsset(asset, "bob"), { code: "ASSET_NOT_FOUND" }));
test("unready assets are not usable", () =>
  assert.throws(() => assertOwnedReadyAsset({ ...asset, status: "uploading" }, "alice")));
const audio = (assetId = "a") => ({ slot: "audio", type: "asset", assetId });
test("compatible, owned input passes", () =>
  validateInputs(deployment, "audio.transcribe", [audio()], [asset], "alice"));
test("operation mismatch is rejected", () =>
  assert.throws(() => validateInputs(deployment, "video.describe", [audio()], [asset], "alice"), {
    code: "OPERATION_NOT_SUPPORTED",
  }));
test("unknown slot is rejected", () =>
  assert.throws(
    () =>
      validateInputs(
        deployment,
        "audio.transcribe",
        [{ ...audio(), slot: "video" }],
        [asset],
        "alice",
      ),
    { code: "INPUT_SLOT_UNKNOWN" },
  ));
test("text cannot be sent to a file slot", () =>
  assert.throws(
    () =>
      validateInputs(
        deployment,
        "audio.transcribe",
        [{ slot: "audio", type: "text", text: "x" }],
        [],
        "alice",
      ),
    { code: "INPUT_TYPE_MISMATCH" },
  ));
test("a file cannot be sent to a text slot", () =>
  assert.throws(
    () =>
      validateInputs(
        multi,
        "image.describe",
        [
          { slot: "images", type: "asset", assetId: "a" },
          { slot: "prompt", type: "asset", assetId: "a" },
        ],
        [asset],
        "alice",
      ),
    { code: "INPUT_TYPE_MISMATCH" },
  ));
test("required slot must be present", () =>
  assert.throws(
    () =>
      validateInputs(
        multi,
        "image.describe",
        [{ slot: "prompt", type: "text", text: "x" }],
        [],
        "alice",
      ),
    { code: "INPUT_REQUIRED" },
  ));
test("maxItems is enforced per slot", () =>
  assert.throws(
    () => validateInputs(deployment, "audio.transcribe", [audio(), audio()], [asset], "alice"),
    { code: "TOO_MANY_INPUTS" },
  ));
test("a text slot holds one value", () =>
  assert.throws(
    () =>
      validateInputs(
        multi,
        "image.describe",
        [
          { slot: "images", type: "asset", assetId: "a" },
          { slot: "prompt", type: "text", text: "x" },
          { slot: "prompt", type: "text", text: "y" },
        ],
        [asset],
        "alice",
      ),
    { code: "TOO_MANY_INPUTS" },
  ));
test("several inputs across slots are accepted", () =>
  validateInputs(
    multi,
    "image.describe",
    [
      { slot: "images", type: "asset", assetId: "a" },
      { slot: "prompt", type: "text", text: "compare" },
      { slot: "images", type: "asset", assetId: "b" },
    ],
    [asset, { ...asset, id: "b" }],
    "alice",
  ));
test("optional slot may be omitted", () =>
  validateInputs(
    multi,
    "image.describe",
    [{ slot: "images", type: "asset", assetId: "a" }],
    [asset],
    "alice",
  ));
test("every asset input must be owned", () =>
  assert.throws(
    () =>
      validateInputs(
        multi,
        "image.describe",
        [
          { slot: "images", type: "asset", assetId: "a" },
          { slot: "images", type: "asset", assetId: "b" },
        ],
        [asset, { ...asset, id: "b", ownerId: "bob" }],
        "alice",
      ),
    { code: "ASSET_NOT_FOUND" },
  ));
test("model file limit is enforced", () =>
  assert.throws(
    () =>
      validateInputs(
        deployment,
        "audio.transcribe",
        [audio()],
        [{ ...asset, byteSize: 101 }],
        "alice",
      ),
    { code: "MODEL_FILE_LIMIT_EXCEEDED" },
  ));
test("claimed but incompatible file type is rejected", () =>
  assert.throws(
    () =>
      validateInputs(
        deployment,
        "audio.transcribe",
        [audio()],
        [{ ...asset, mimeType: "video/mp4" }],
        "alice",
      ),
    { code: "FILE_TYPE_NOT_SUPPORTED" },
  ));
test("empty text and overlong text are rejected", () => {
  for (const text of ["  ", "x".repeat(51)])
    assert.throws(
      () =>
        validateInputs(
          multi,
          "image.describe",
          [
            { slot: "images", type: "asset", assetId: "a" },
            { slot: "prompt", type: "text", text },
          ],
          [asset],
          "alice",
        ),
      { code: "TEXT_LIMIT_EXCEEDED" },
    );
});
test("canonical object order does not affect fingerprint", () =>
  assert.equal(fingerprint({ a: 1, b: 2 }), fingerprint({ b: 2, a: 1 })));
test("array order remains meaningful", () =>
  assert.notEqual(fingerprint([1, 2]), fingerprint([2, 1])));
test("owners scope request fingerprints", () =>
  assert.notEqual(
    fingerprint({ owner: "alice", text: "x" }),
    fingerprint({ owner: "bob", text: "x" }),
  ));
test("parameter changes alter fingerprints", () =>
  assert.notEqual(fingerprint({ speed: 1 }), fingerprint({ speed: 2 })));
test("non-finite values are not canonical JSON", () =>
  assert.throws(() => canonicalJson({ number: Infinity })));
