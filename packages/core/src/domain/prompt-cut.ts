const head = 600;
const tail = 400;
const separator = "\n…\n";

/**
 * What the Classifier reads of a prompt: all of it, or its start and its end if it is long, so that
 * a question after a long paste is kept. Lengths count code points, never UTF-16 units. Every
 * implementation of this cut must pass `test/fixtures/prompt-cut.json`.
 */
export const cutPrompt = (prompt: string): string => {
  const points = Array.from(prompt);
  if (points.length <= head + tail) return prompt;
  return points.slice(0, head).join("") + separator + points.slice(-tail).join("");
};
