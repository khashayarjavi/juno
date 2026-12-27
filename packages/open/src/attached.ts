import type { GivenFile } from "../../engine/src/index.js";
import { type GivenTo, type Media, givenAs } from "../../documents/src/index.js";
import type { Message } from "./conversation.js";
import type { Sent } from "./forms/form.js";

/** The conversation holds his files' ids (D-783): each question is made with them, for the model that is asked now. */
export function withFiles(messages: readonly Message[], to: GivenTo, give: (id: string) => GivenFile | null): readonly Sent[] {
  return messages.map((message): Sent => {
    if (message.role !== "user") return message;
    const { files, ...said } = message;
    if (files === undefined || files.length === 0) return said;
    const each = files.map(({ id, name }) => givenAs(name, give(id), to));
    const media = each.flatMap((file): readonly Media[] => (file.media === null ? [] : [file.media]));
    return { ...said, text: [said.text, ...each.map((file) => file.words)].filter((text) => text !== "").join("\n\n"), ...(media.length === 0 ? {} : { media }) };
  });
}
