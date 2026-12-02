/**
 * @jest-environment jsdom
 */
import { expect } from "@jest/globals";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { EditorView as CodeMirror } from "@codemirror/view";
import {
  Completion,
  completionStatus,
  currentCompletions,
  selectedCompletion,
  setSelectedCompletion,
} from "@codemirror/autocomplete";
import { codePlugin, CodeBlockView } from "../src/codeview";
import { ThemeStyle, WaterproofCompletion, WaterproofSymbol } from "../src/api";
import { WaterproofSchema } from "../src/schema";
import { WaterproofEditor } from "../src/editor";

// Space should only accept `\` symbol completions (e.g. `\alpha` -> α).
// Proof steps contain spaces, and document symbols (definitions and lemmas
// sent by the language server) are often prefixes of what the user is typing,
// so space must not accept those.

jest.mock("../src/inputArea.ts", () => ({
  INPUT_AREA_PLUGIN_KEY: {
    getState: jest.fn(() => ({ teacher: true })),
  },
}));

const TACTICS: WaterproofCompletion[] = [
  {
    label: "We conclude that ...",
    type: "type",
    detail: "proof step",
    template: "We conclude that ${0}.",
  },
];

const SYMBOLS: WaterproofSymbol[] = [
  { label: "\\alpha", type: "symbol", apply: "α" },
  { label: "\\to", type: "symbol", apply: "→" },
  { label: "\\top", type: "symbol", apply: "⊤" },
];

/** Document symbols, as sent by the language server (see `handleCompletions`). */
const DOCUMENT_SYMBOLS: Completion[] = [
  { label: "x_le_y", detail: "lemma", type: "variable" },
  { label: "lemma_a", detail: "lemma", type: "variable" },
];

// jsdom does not implement layout, which CodeMirror's tooltips ask for.
beforeAll(() => {
  const noRects = () => [] as unknown as DOMRectList;
  const emptyRect = () => new DOMRect();
  Range.prototype.getClientRects = noRects;
  Range.prototype.getBoundingClientRect = emptyRect;
});

let cm: CodeMirror;

/** Creates a code cell the way the editor does, through the code plugin. */
beforeEach(() => {
  const plugin = codePlugin(
    TACTICS,
    SYMBOLS,
    {
      diagnosticsVersion: 0,
      getPartialDiagnosticsInRange: () => [],
    } as unknown as WaterproofEditor,
    ThemeStyle.Light,
  );
  const node = WaterproofSchema.nodes.code.create();
  const state = EditorState.create({
    schema: WaterproofSchema,
    plugins: [plugin],
    doc: WaterproofSchema.nodes.doc.create({}, [node]),
  });
  const outerView = { state, editable: true, dispatch: jest.fn() };
  const nodeView = plugin.props.nodeViews!.code.call(
    plugin,
    node,
    outerView as unknown as EditorView,
    () => 0,
    [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    undefined as any,
  ) as CodeBlockView;
  // Keep edits inside the cell; there is no real outer ProseMirror view.
  nodeView.forwardUpdate = jest.fn();
  nodeView.handleNewComplete(DOCUMENT_SYMBOLS);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cm = (nodeView as any)._codemirror;
  document.body.appendChild(cm.dom);
});

afterEach(() => {
  cm.destroy();
  cm.dom.remove();
});

/** Types `text` at the end of the cell, as the user would. */
function type(text: string) {
  const end = cm.state.doc.length;
  cm.dispatch({
    changes: { from: end, insert: text },
    selection: { anchor: end + text.length },
    userEvent: "input.type",
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits until the completion popup is open (completions are activated
 * asynchronously), and then a little longer, like a user reading the popup.
 * CodeMirror ignores `acceptCompletion` in the first 75ms after it opens.
 */
async function waitForCompletions() {
  for (let i = 0; i < 100; i++) {
    if (
      completionStatus(cm.state) === "active" &&
      currentCompletions(cm.state).length > 0
    ) {
      await sleep(100);
      return;
    }
    await sleep(10);
  }
  throw new Error("Completion popup did not open");
}

/**
 * Presses space. Returns whether a key handler claimed the event; if none did,
 * the browser would insert the space, which jsdom does not do.
 */
function pressSpace(): boolean {
  const event = new KeyboardEvent("keydown", {
    key: " ",
    code: "Space",
    keyCode: 32,
    bubbles: true,
    cancelable: true,
  });
  cm.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

const text = () => cm.state.doc.toString();

describe("accepting completions on space", () => {
  test("symbol completions are committed on space", async () => {
    type("\\alph");
    await waitForCompletions();
    expect(selectedCompletion(cm.state)?.label).toBe("\\alpha");

    const handled = pressSpace();

    expect(text()).toBe("α");
    // The space itself is still typed after the symbol.
    expect(handled).toBe(false);
  });

  test("only symbol completions get space as commit character", async () => {
    type("\\al");
    await waitForCompletions();

    const commitChars = Object.fromEntries(
      currentCompletions(cm.state).map((c) => [c.label, c.commitCharacters]),
    );
    expect(commitChars["\\alpha"]).toEqual([" "]);
    expect(commitChars["lemma_a"]).toBeUndefined();
  });

  test("an exactly typed symbol wins over longer ones", async () => {
    type("\\to");
    await waitForCompletions();

    pressSpace();

    expect(text()).toBe("→");
  });

  test("document symbols are not accepted on space", async () => {
    // Mid-line, so only document symbols are offered (no proof steps).
    type("rewrite (x");
    await waitForCompletions();
    expect(selectedCompletion(cm.state)?.label).toBe("x_le_y");

    const handled = pressSpace();

    expect(text()).toBe("rewrite (x");
    expect(handled).toBe(false);
  });

  test("a selected document symbol among symbol completions is not accepted on space", async () => {
    // `\al` also matches document symbols on its trailing `l`.
    type("\\al");
    await waitForCompletions();
    const index = currentCompletions(cm.state).findIndex(
      (c) => c.label === "lemma_a",
    );
    expect(index).toBeGreaterThanOrEqual(0);
    cm.dispatch({ effects: setSelectedCompletion(index) });

    pressSpace();

    expect(text()).toBe("\\al");
  });

  test("proof steps are not accepted on space", async () => {
    type("We con");
    await waitForCompletions();
    expect(selectedCompletion(cm.state)?.label).toBe("We conclude that ...");

    const handled = pressSpace();

    expect(text()).toBe("We con");
    expect(handled).toBe(false);
  });

  test("space without an open completion leaves the text alone", () => {
    type("x");
    expect(completionStatus(cm.state)).not.toBe("active");

    const handled = pressSpace();

    expect(text()).toBe("x");
    expect(handled).toBe(false);
  });
});
