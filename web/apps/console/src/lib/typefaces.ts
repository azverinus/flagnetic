/** How long the first screen waits for the typefaces before it shows in the fallback. */
const patience = 1_000;

/**
 * Loads the console's typefaces, so the first screen that sets a key in the
 * monospaced one does not draw it in the fallback and move its columns when
 * the typeface arrives. The files are the binary's own and stay in the
 * browser's cache. One that fails or takes over a second is not waited for:
 * the text shows in the fallback until then.
 */
export async function loadTypefaces(
  faces: Iterable<Pick<FontFace, "load">> = document.fonts,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enough = new Promise<void>((done) => {
    timer = setTimeout(done, patience);
  });
  await Promise.race([Promise.allSettled(Array.from(faces, (face) => face.load())), enough]);
  clearTimeout(timer);
}
