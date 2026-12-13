import { resolveAnchors } from "./anchors.js";
import { defaultCriticality, guessKind, type BeliefKind } from "./belief.js";
import { extractBeliefs } from "./extract.js";
import type { Provider } from "./providers/types.js";
import type { AddResult, BeliefStore } from "./store.js";

/** `bd pin "students only see their own orders"`: add a belief by hand. Pins always win. */
export async function pinBelief(
  cwd: string,
  store: BeliefStore,
  sha: string,
  text: string,
  kind: BeliefKind = guessKind(text),
): Promise<AddResult> {
  const clean = text.trim();
  if (!clean) throw new Error("A belief needs some text.");
  return store.addBelief({
    text: clean,
    kind,
    anchors: await resolveAnchors(cwd, sha, clean),
    sourceType: "pin",
    sourceRef: `bd pin "${clean}"`,
    criticality: defaultCriticality(kind, clean),
  });
}

/** Extract beliefs from a prompt given to an agent and store the new ones. */
export async function captureFromPrompt(
  cwd: string,
  store: BeliefStore,
  sha: string,
  prompt: string,
  provider?: Provider,
): Promise<AddResult[]> {
  const extraction = await extractBeliefs(prompt, { provider });
  const results: AddResult[] = [];
  for (const b of extraction.beliefs) {
    results.push(
      store.addBelief({
        text: b.text,
        kind: b.kind,
        anchors: await resolveAnchors(cwd, sha, b.text, b.anchor_hints),
        sourceType: "prompt",
        sourceRef: b.quote || prompt.slice(0, 200),
        criticality: defaultCriticality(b.kind, b.text),
      }),
    );
  }
  return results;
}
