import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { Slice } from "prosemirror-model";
import { EditorView } from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import { promptDocument, promptEditorState, promptFragmentText, promptTextBetween } from "@/lib/omp/prompt-editor";
import { cn } from "@/lib/utils";

export interface PromptEditorHandle {
  focus(): void;
  replaceSelection(insert: (before: string, after: string) => string): void;
}

interface PromptEditorProps {
  ref: Ref<PromptEditorHandle>;
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onPaste?: (event: ClipboardEvent) => void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  "aria-label": string;
}

function insertText(view: EditorView, text: string) {
  view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(promptDocument(text).content)).scrollIntoView());
}

export function PromptEditor(props: PromptEditorProps) {
  const { ref, value, disabled, className, placeholder, "aria-label": label } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const propsRef = useRef(props);
  const current = useRef(value);

  useImperativeHandle(ref, () => ({
    focus() {
      const view = viewRef.current;
      if (view?.editable) view.focus();
    },
    replaceSelection(insert) {
      const view = viewRef.current;
      if (!view?.editable) return;
      const { doc, selection: { from, to } } = view.state;
      insertText(view, insert(promptTextBetween(doc, 0, from), promptTextBetween(doc, to)));
    },
  }), []);

  useLayoutEffect(() => { propsRef.current = props; });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let compositionTimer: number | undefined;
    const composing = () => viewRef.current?.composing ?? false;
    const view = new EditorView(host, {
      state: promptEditorState(current.current, composing),
      dispatchTransaction(tr) {
        const previous = view.state.doc;
        view.updateState(view.state.apply(tr));
        if (view.state.doc === previous) return;
        const text = promptTextBetween(view.state.doc);
        if (text === current.current) return;
        current.current = text;
        propsRef.current.onChange(text);
      },
      clipboardTextSerializer: (slice) => promptFragmentText(slice.content),
      handleKeyDown(_view, event) {
        propsRef.current.onKeyDown?.(event);
        return event.defaultPrevented;
      },
      handleDOMEvents: {
        paste(view, event) {
          if (!view.editable) return false;
          propsRef.current.onPaste?.(event);
          if (!event.defaultPrevented) {
            const text = event.clipboardData?.getData("text/plain");
            event.preventDefault();
            if (text) insertText(view, text);
          }
          return true;
        },
        compositionend(view) {
          clearTimeout(compositionTimer);
          compositionTimer = window.setTimeout(() => view.dispatch(view.state.tr.setMeta("normalizeSkills", true)), 30);
          return false;
        },
      },
    });
    viewRef.current = view;
    return () => {
      clearTimeout(compositionTimer);
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.setProps({
      editable: () => !disabled,
      attributes: (state) => ({
        class: cn("prompt-editor", className),
        role: "textbox",
        tabindex: disabled ? "-1" : "0",
        "aria-label": label,
        "aria-multiline": "true",
        "aria-disabled": String(Boolean(disabled)),
        "data-empty": String(state.doc.childCount === 1 && !state.doc.firstChild?.content.size),
        ...(placeholder ? { "aria-placeholder": placeholder } : {}),
      }),
    });
  }, [className, disabled, label, placeholder]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || current.current === value) return;
    current.current = value;
    view.updateState(promptEditorState(value, () => view.composing));
  }, [value]);

  return <div ref={hostRef} className="min-w-0" />;
}
