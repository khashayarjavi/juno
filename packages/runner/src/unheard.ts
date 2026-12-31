import process from "node:process";

/**
 * From now on this process goes on when nobody reads what it says (D-792). The window of a start reads JUNO's words and may
 * be closed at any moment: a word said after that must end neither JUNO nor an update that is putting it in place.
 */
export function goesOnUnheard(streams: readonly NodeJS.EventEmitter[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) stream.on("error", () => undefined);
}
