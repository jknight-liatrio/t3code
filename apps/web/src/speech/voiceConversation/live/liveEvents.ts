import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * The live voice session events T3 Code acts on, as OpenAI's Live API sends them over the
 * session's data channel. Everything else it sends is ignored.
 */
const LiveServerEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("session.started") }),
  /** A fragment of what the person said. Fragments arrive in order and never say a turn is over. */
  Schema.Struct({ type: Schema.Literal("session.input_transcript.delta"), delta: Schema.String }),
  /** A fragment of what the model is saying. */
  Schema.Struct({ type: Schema.Literal("session.output_transcript.delta"), delta: Schema.String }),
  /** The model wants work done. It names the delegation, not the work. */
  Schema.Struct({
    type: Schema.Literal("session.delegation.created"),
    delegation: Schema.Struct({ id: Schema.String, target: Schema.String }),
  }),
  Schema.Struct({ type: Schema.Literal("session.closed"), reason: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("error"),
    error: Schema.Struct({ message: Schema.String, code: Schema.optionalKey(Schema.String) }),
  }),
]);
export type LiveServerEvent = typeof LiveServerEvent.Type;

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(LiveServerEvent));

/** The event a data-channel message carries, or null for one T3 Code does not act on. */
export function parseLiveServerEvent(data: unknown): LiveServerEvent | null {
  return typeof data === "string" ? Option.getOrNull(decode(data)) : null;
}

/** What T3 Code tells the session. `delegationId` ties it to work the model asked for. */
export type LiveClientEvent =
  /** Something for the model to tell the person. */
  | {
      readonly type: "session.commentary.append";
      readonly delegation_id: string | null;
      readonly content: string;
    }
  /** Something for the model to know without saying it. */
  | {
      readonly type: "session.thinking.append";
      readonly delegation_id: string | null;
      readonly content: string;
    }
  | { readonly type: "session.close" };
