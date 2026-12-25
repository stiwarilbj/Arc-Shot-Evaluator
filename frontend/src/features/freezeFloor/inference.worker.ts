import * as ort from "onnxruntime-web/webgpu";
import { COURT_MODEL, PERSON_MODEL, PLAYER_MODEL } from "./model.ts";
import { checkedAsset } from "./checkedAsset.ts";
import { anchorsFromFit, recognitionOf } from "./autoAnchors.ts";
import { COURTS, isCourtType } from "./courts.ts";
import {
  courtArea,
  floorNear,
  searchCourt,
  type NetInput,
} from "./courtSearch.ts";
import {
  busierHalf,
  courtFilter,
  findPeople,
  PERSON_CHANNELS,
  PERSON_SIZE,
  playerHeight,
} from "./people.ts";
import { showsOtherHalf, turnFit, type Pixels } from "./courtFit.ts";
import type { TeamColors } from "./teams.ts";
import type {
  Anchor,
  Contact,
  InferenceRequest,
  InferenceResponse,
  Point,
} from "./types.ts";
ort.env.wasm.numThreads = 1;
// Vite serves the runtime from its pinned package, on the same origin.
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import wasmMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmMjs };
type Asset =
  | typeof COURT_MODEL
  | typeof PERSON_MODEL
  | typeof PLAYER_MODEL;
type Loaded = {
  data: Uint8Array;
  session: ort.InferenceSession;
  provider: "webgpu" | "wasm";
};
// Paused video frames reuse the loaded models until the page lets them go
const loaded = new Map<string, Loaded>();
async function model(asset: Asset): Promise<Loaded> {
  const ready = loaded.get(asset.file);
  if (ready) return ready;
  const url = new URL(
      `${import.meta.env.BASE_URL}${asset.file}`,
      self.location.origin,
    ).href,
    data = await checkedAsset(url, asset);
  let value: Loaded;
  try {
    value = {
      data,
      session: await ort.InferenceSession.create(data, {
        executionProviders: ["webgpu"],
      }),
      provider: "webgpu",
    };
  } catch {
    value = {
      data,
      session: await ort.InferenceSession.create(data, {
        executionProviders: ["wasm"],
      }),
      provider: "wasm",
    };
  }
  loaded.set(asset.file, value);
  return value;
}
// One pass through a model · A graphics failure falls back to the processor
async function run(
  value: Loaded,
  data: Float32Array,
  width: number,
  height: number,
  count = 1,
): Promise<{ data: Float32Array; dims: readonly number[] }> {
  const once = async () => {
    const tensor = new ort.Tensor("float32", data, [
      count,
      3,
      height,
      width,
    ]);
    let outputs: Record<string, ort.Tensor> | undefined;
    try {
      outputs = await value.session.run({
        [value.session.inputNames[0]]: tensor,
      });
      const out = outputs[value.session.outputNames[0]];
      if (!(out?.data instanceof Float32Array))
        throw new RangeError(
          "Invalid model predictions · Align by hand or retry",
        );
      return { data: out.data.slice(), dims: [...out.dims] };
    } finally {
      tensor.dispose();
      if (outputs) for (const t of Object.values(outputs)) t.dispose();
    }
  };
  try {
    return await once();
  } catch (error) {
    if (value.provider === "wasm" || error instanceof RangeError) throw error;
    await value.session.release().catch(() => {});
    value.session = await ort.InferenceSession.create(value.data, {
      executionProviders: ["wasm"],
    });
    value.provider = "wasm";
    return once();
  }
}
function read(image: ImageBitmap): Pixels {
  const canvas = new OffscreenCanvas(image.width, image.height),
    context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw Error("This browser could not read the picture");
  context.drawImage(image, 0, 0);
  return {
    data: context.getImageData(0, 0, image.width, image.height).data,
    width: image.width,
    height: image.height,
    channels: 4,
  };
}
const processor = (p: Loaded["provider"]) =>
  p === "wasm" ? "CPU" : "WebGPU";
type Payload<R = InferenceResponse> = R extends InferenceResponse
  ? Omit<R, "imageId" | "jobId" | "revision">
  : never;
let busy = false;
self.onmessage = async (e: MessageEvent<InferenceRequest>) => {
  const r = e.data;
  if (
    !r ||
    r.type !== "analyze" ||
    typeof r.imageId !== "string" ||
    typeof r.jobId !== "string" ||
    !Number.isSafeInteger(r.revision) ||
    r.revision < 0 ||
    !(r.image instanceof ImageBitmap) ||
    r.image.width > 2048 ||
    r.image.height > 2048 ||
    (r.court !== undefined && !isCourtType(r.court)) ||
    (r.likely !== undefined && !isCourtType(r.likely)) ||
    busy
  ) {
    if (r?.image instanceof ImageBitmap) r.image.close();
    return;
  }
  busy = true;
  const send = (data: Payload) =>
    self.postMessage({
      ...data,
      imageId: r.imageId,
      jobId: r.jobId,
      revision: r.revision,
    });
  try {
    if (!loaded.has(COURT_MODEL.file))
      send({
        type: "progress",
        message:
          "Downloading and checking the court model · First use can take a moment",
      });
    const pixels = read(r.image),
      courtModel = await model(COURT_MODEL);
    send({
      type: "progress",
      message: `Finding the court lines · ${processor(courtModel.provider)}`,
    });
    const { fit, close, views } = await searchCourt(
      pixels,
      async (input: NetInput) => {
        const out = await run(
          courtModel,
          input.data,
          input.width,
          input.height,
        );
        return out.data;
      },
      r.court,
      r.likely,
    );
    const landmarks = (f: typeof fit) =>
      f ? anchorsFromFit(f, pixels.width, pixels.height) : [];
    let anchors: Anchor[] = landmarks(fit),
      otherHalf: Anchor[] = [];
    const recognition = fit && anchors.length ? recognitionOf(fit) : null,
      warnings: string[] = [];
    if (!recognition)
      warnings.push(
        "No reliable court lines found in this picture · Place four floor landmarks by hand, or pick the court type and try again",
      );
    else if (recognition.level === "weak")
      warnings.push(
        "Only a little of the court could be matched · Check the overlay closely before using it",
      );
    if (recognition && close)
      warnings.push(
        `The lines fit these markings nearly as well: ${COURTS[close].label} · Pick the type under Court if you know it`,
      );
    let contacts: Contact[] = [],
      teamColors: TeamColors | undefined,
      provider = courtModel.provider;
    try {
      if (!loaded.has(PERSON_MODEL.file))
        send({
          type: "progress",
          message: "Downloading and checking the player model",
        });
      const personModel = await model(PERSON_MODEL);
      send({
        type: "progress",
        message: `Finding players and their feet · ${processor(personModel.provider)}`,
      });
      // A trusted court view tells players from the crowd
      const onCourt =
        fit && recognition && recognition.level !== "weak"
          ? courtFilter(fit, pixels)
          : undefined;
      const people = await findPeople(
        pixels,
        async (input) => {
          const { data, dims } = await run(
            personModel,
            input,
            PERSON_SIZE,
            PERSON_SIZE,
          );
          if (
            dims.length !== 3 ||
            dims[0] !== 1 ||
            dims[1] !== PERSON_CHANNELS ||
            dims[2] < 1 ||
            dims[2] > 20000 ||
            data.length !== PERSON_CHANNELS * dims[2] ||
            !data.every(Number.isFinite)
          )
            throw new RangeError("Invalid player predictions");
          return { values: data, n: dims[2] };
        },
        {
          region: fit && recognition ? courtArea(fit, pixels) : null,
          playerHeight: fit && recognition ? playerHeight(fit, pixels) : null,
          onCourt,
          floor: (foot, height) =>
            floorNear(
              views,
              { x: foot.x * pixels.width, y: foot.y * pixels.height },
              height * pixels.height,
            ),
          look: async (input) => {
            if (!loaded.has(PLAYER_MODEL.file))
              send({
                type: "progress",
                message: "Downloading and checking the team model",
              });
            const playerModel = await model(PLAYER_MODEL);
            send({
              type: "progress",
              message: `Sorting the teams · ${processor(playerModel.provider)}`,
            });
            const out = await run(
              playerModel,
              input.data,
              input.width,
              input.height,
              input.count,
            );
            return out.data;
          },
        },
      );
      contacts = people.contacts;
      teamColors = people.teamColors;
      warnings.push(...people.warnings);
      if (personModel.provider === "wasm") provider = "wasm";
    } catch (e) {
      warnings.push(
        e instanceof Error && e.name === "TimeoutError"
          ? `Player proposals unavailable · ${e.message}`
          : "Player proposals unavailable · Add contacts by hand",
      );
    }
    // A whole court in view can be read from either basket
    if (fit && recognition && showsOtherHalf(fit)) {
      otherHalf = landmarks(turnFit(fit));
      const busier = busierHalf(
        fit,
        contacts.map((c) => c.image),
        pixels,
      );
      if (otherHalf.length && busier !== fit)
        [anchors, otherHalf] = [otherHalf, anchors];
    }
    send({
      type: "result",
      anchors,
      ...(otherHalf.length ? { otherHalf } : {}),
      contacts,
      ...(teamColors ? { teamColors } : {}),
      provider,
      warnings: warnings.slice(0, 10),
      ...(recognition && fit ? { court: fit.court, recognition } : {}),
    });
  } catch (e) {
    send({
      type: "error",
      message:
        e instanceof Error
          ? e.message.slice(0, 1000)
          : "Automatic alignment interrupted · Manual landmarks remain available",
    });
  } finally {
    try {
      r.image.close();
    } catch {
      // Always reset the worker state, even if the bitmap is already closed
    }
    busy = false;
  }
};
