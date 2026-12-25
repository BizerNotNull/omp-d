import { baseKeymap } from "prosemirror-commands";
import { closeHistory, history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { Schema, type Fragment, type Node, type ResolvedPos } from "prosemirror-model";
import { EditorState, Plugin, TextSelection, type Command } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { localExecutionPrefix } from "./local-execution";
import { magicKeywordGradients, magicKeywordRanges } from "./magic-keywords";
import { skillReferenceRanges } from "./skill-references";

const schema = new Schema({ nodes: {
  doc: { content: "paragraph+" },
  paragraph: { content: "inline*", whitespace: "pre", toDOM: () => ["p", 0], parseDOM: [{ tag: "p" }] },
  text: { group: "inline" },
  skill: {
    inline: true,
    group: "inline",
    attrs: { raw: {}, name: {}, suffix: {} },
    leafText: (node) => node.attrs.raw,
    toDOM: (node) => ["span", { class: "skill-reference", "aria-label": node.attrs.raw },
      ["span", { class: "skill-reference-icon", "aria-hidden": "true" }],
      ["span", { class: "skill-reference-name" }, node.attrs.name], node.attrs.suffix],
  },
} });

function paragraph(text: string): Node {
  const children: Node[] = [];
  let end = 0;
  for (const { from, to, nameFrom, nameTo } of skillReferenceRanges(text)) {
    if (end < from) children.push(schema.text(text.slice(end, from)));
    children.push(schema.nodes.skill.create({ raw: text.slice(from, to), name: text.slice(nameFrom, nameTo), suffix: text.slice(nameTo, to) }));
    end = to;
  }
  if (end < text.length) children.push(schema.text(text.slice(end)));
  return schema.nodes.paragraph.create(null, children);
}

export function promptDocument(text: string): Node {
  return schema.nodes.doc.create(null, text.split(/\r\n?|\n/).map(paragraph));
}

export function promptFragmentText(content: Fragment): string {
  const parts: string[] = [];
  content.forEach((node) => parts.push(node.textContent));
  return parts.join(content.firstChild?.isInline ? "" : "\n");
}

export function promptTextBetween(doc: Node, from = 0, to = doc.content.size): string {
  // Keep the paragraph wrappers so empty lines also survive a clipboard round trip.
  return promptFragmentText(from === 0 && to === doc.content.size ? doc.content : doc.slice(from, to, true).content);
}

function rawOffset(line: Node, position: number): number {
  let raw = 0;
  line.forEach((node, offset) => {
    if (offset < position) raw += node.isText ? Math.min(position - offset, node.nodeSize) : node.attrs.raw.length;
  });
  return raw;
}

function linePosition(line: Node, raw: number, bias: number): number {
  let pos = 0;
  for (let index = 0; index < line.childCount; index++) {
    const node = line.child(index);
    const length = node.isText ? node.nodeSize : node.attrs.raw.length;
    if (raw <= length) {
      if (node.isText) return pos + raw;
      return pos + (raw === length || (raw > 0 && (bias > 0 || (bias === 0 && raw * 2 >= length))) ? 1 : 0);
    }
    raw -= length;
    pos += node.nodeSize;
  }
  return pos;
}

function remapToNormalizedDoc($pos: ResolvedPos, doc: Node, bias: number): number {
  let pos = 1;
  const index = $pos.index(0);
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return pos + linePosition(doc.child(index), rawOffset($pos.parent, $pos.parentOffset), bias);
}

function skillNormalization(composing: () => boolean) {
  return new Plugin({
    appendTransaction(transactions, _oldState, state) {
      if (composing() || !transactions.some((tr) => tr.docChanged || tr.getMeta("normalizeSkills"))) return;
      const tr = state.tr;
      for (let i = state.doc.childCount - 1, pos = state.doc.content.size; i >= 0; i--) {
        const line = state.doc.child(i);
        pos -= line.nodeSize;
        const raw = line.textContent;
        if (!raw.includes("skill:")) continue;
        const normalized = paragraph(raw).content;
        const start = line.content.findDiffStart(normalized);
        if (start == null) continue;
        const { a, b } = line.content.findDiffEnd(normalized)!;
        const overlap = Math.max(0, start - Math.min(a, b));
        tr.replaceWith(pos + 1 + start, pos + 1 + a + overlap, normalized.cut(start, b + overlap));
      }
      if (!tr.docChanged) return;
      const { selection } = state;
      if (selection instanceof TextSelection && selection.$from.depth && selection.$to.depth) {
        const from = remapToNormalizedDoc(selection.$from, tr.doc, selection.empty ? 0 : -1);
        const to = selection.empty ? from : remapToNormalizedDoc(selection.$to, tr.doc, 1);
        const backward = selection.anchor > selection.head;
        tr.setSelection(TextSelection.create(tr.doc, backward ? to : from, backward ? from : to));
      }
      return tr;
    },
  });
}

function editorDecorations({ doc, selection }: EditorState) {
  const decorations: Decoration[] = [];
  const text = promptTextBetween(doc);
  const execution = localExecutionPrefix(text);
  const keywords = magicKeywordRanges(text);
  let raw = 0;
  let index = 0;
  doc.forEach((line, pos) => {
    const end = raw + line.textContent.length;
    if (execution && execution.from >= raw && execution.from < end) {
      const start = linePosition(line, execution.from - raw, 1);
      const finish = linePosition(line, Math.min(end, execution.to) - raw, -1);
      if (start < finish) decorations.push(Decoration.inline(pos + 1 + start, pos + 1 + finish, {
        class: "exec-prefix", "data-kind": execution.kind,
      }));
    }
    while (index < keywords.length && keywords[index].from < end) {
      const { from, to, word } = keywords[index++];
      const start = linePosition(line, from - raw, 1);
      const finish = linePosition(line, to - raw, -1);
      if (start < finish) decorations.push(Decoration.inline(pos + 1 + start, pos + 1 + finish, {
        class: "magic-keyword", "data-keyword": word, style: `--keyword-gradient: ${magicKeywordGradients[word]}`,
      }));
    }
    if (!selection.empty && selection.from < pos + line.nodeSize && selection.to > pos) {
      line.forEach((child, offset) => {
        const start = pos + 1 + offset;
        if (child.type === schema.nodes.skill && selection.from <= start && selection.to >= start + child.nodeSize) {
          decorations.push(Decoration.node(start, start + child.nodeSize, { class: "skill-reference-selected" }));
        }
      });
    }
    raw = end + 1;
  });
  return DecorationSet.create(doc, decorations);
}

function moveAcrossSkill(direction: -1 | 1, extend: boolean): Command {
  return (state, dispatch) => {
    const { selection } = state;
    const { $head, anchor } = selection;
    if ((!extend && !selection.empty) || (direction < 0 ? $head.nodeBefore : $head.nodeAfter)?.type !== schema.nodes.skill) return false;
    const head = $head.pos + direction;
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, extend ? anchor : head, head)));
    return true;
  };
}

export function promptEditorState(text: string, composing = () => false): EditorState {
  const doc = promptDocument(text);
  return EditorState.create({
    doc,
    selection: TextSelection.atEnd(doc),
    plugins: [
      history(),
      keymap({
        "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo,
        "Shift-Enter": baseKeymap.Enter,
        ArrowLeft: moveAcrossSkill(-1, false), ArrowRight: moveAcrossSkill(1, false),
        "Shift-ArrowLeft": moveAcrossSkill(-1, true), "Shift-ArrowRight": moveAcrossSkill(1, true),
        Backspace: deleteAdjacentSkill(-1), Delete: deleteAdjacentSkill(1),
      }),
      keymap(baseKeymap),
      skillNormalization(composing),
      new Plugin({
        state: {
          init: (_, state) => editorDecorations(state),
          apply: (tr, previous, _old, state) => tr.docChanged || tr.selectionSet ? editorDecorations(state) : previous,
        },
        props: { decorations(state) { return this.getState(state); } },
      }),
    ],
  });
}

function deleteAdjacentSkill(direction: -1 | 1): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (!selection.empty) {
      let includesSkill = false;
      state.doc.nodesBetween(selection.from, selection.to, (node) => {
        if (node.type === schema.nodes.skill) includesSkill = true;
        return !includesSkill;
      });
      if (!includesSkill) return false;
      dispatch?.(closeHistory(state.tr.deleteSelection()));
      return true;
    }
    const { $head } = selection;
    if ((direction < 0 ? $head.nodeBefore : $head.nodeAfter)?.type !== schema.nodes.skill) return false;
    dispatch?.(closeHistory(state.tr.delete($head.pos + Math.min(0, direction), $head.pos + Math.max(0, direction))));
    return true;
  };
}
