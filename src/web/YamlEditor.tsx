import { yaml } from "@codemirror/lang-yaml"
import { Compartment, EditorState } from "@codemirror/state"
import { oneDark } from "@codemirror/theme-one-dark"
import { EditorView } from "@codemirror/view"
import { basicSetup } from "codemirror"
import { useEffect, useRef } from "react"
import { useUiStore } from "./ui-store.js"

export interface YamlEditorProps {
  value: string
  onChange?: (next: string) => void
  readOnly?: boolean
  className?: string
}

export function YamlEditor({
  value,
  onChange,
  readOnly = false,
  className = "h-[460px]",
}: YamlEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const themeComp = useRef(new Compartment())
  const readOnlyComp = useRef(new Compartment())
  const theme = useUiStore(s => s.theme)
  const initRef = useRef({ value, theme, readOnly })

  onChangeRef.current = onChange

  useEffect(() => {
    if (!hostRef.current) return
    const state = EditorState.create({
      doc: initRef.current.value,
      extensions: [
        basicSetup,
        yaml(),
        themeComp.current.of(initRef.current.theme === "dark" ? oneDark : []),
        readOnlyComp.current.of(EditorState.readOnly.of(initRef.current.readOnly)),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            onChangeRef.current?.(update.state.doc.toString())
          }
        }),
      ],
    })
    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: themeComp.current.reconfigure(theme === "dark" ? oneDark : []),
    })
  }, [theme])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: readOnlyComp.current.reconfigure(EditorState.readOnly.of(readOnly)),
    })
  }, [readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const currentText = view.state.doc.toString()
    if (currentText !== value) {
      view.dispatch({
        changes: { from: 0, to: currentText.length, insert: value },
      })
    }
  }, [value])

  return (
    <div
      ref={hostRef}
      className={`overflow-hidden rounded-xl border border-zinc-300 dark:border-zinc-800 bg-zinc-50 dark:bg-[#282c34] ${className}`}
    />
  )
}

export default YamlEditor
