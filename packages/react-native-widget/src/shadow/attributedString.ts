import type { SerializedElement, SerializedNode, Style } from '../reconciler/types';

interface AttributedString {
  readonly text: string;
  readonly runs?: readonly TextRun[];
}

interface TextRun {
  text: string;
  style: {
    color?: unknown;
    fontSize?: number;
    fontWeight?: string | number;
    textDecorationLine?: string;
    fontFamily?: string;
  };
}

/** Preserve the compact plain-text snapshot for system-font leaves. */
export function prepareText(el: SerializedElement): void {
  delete el.props.textRuns;
  const style = el.props.style as Style | undefined;
  if (style?.fontFamily || el.children.some(child => child.kind === 'element')) {
    const runs: TextRun[] = [];
    function visit(child: SerializedNode, inherited: Style) {
      if (child.kind === 'text') {
        if (!child.text) return;
        const { color, fontSize, fontWeight, fontFamily, textDecorationLine } = inherited;
        runs.push({
          text: child.text,
          style: {
            color,
            fontSize: typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize > 0
              ? fontSize : undefined,
            fontWeight: typeof fontWeight === 'string' || typeof fontWeight === 'number'
              ? fontWeight : undefined,
            textDecorationLine: typeof textDecorationLine === 'string' ? textDecorationLine : undefined,
            fontFamily: typeof fontFamily === 'string' ? fontFamily : undefined,
          },
        });
        return;
      }
      const next = { ...inherited, ...(child.props.style as object) };
      child.children.forEach(item => visit(item, next));
    }
    visit(el, {});
    el.props.textRuns = runs;
  }
}

// A timer has no static text. Reserve space for its ticking clock.
const TIMER_PLACEHOLDER = '00:00:00';

function textOf(node: SerializedNode): string {
  if (node.kind === 'text') return node.text;
  if (node.type === 'Timer') return TIMER_PLACEHOLDER;
  let text = '';
  for (const child of node.children) text += textOf(child);
  return text;
}

/** Native drawing consumes the same runs that we pass to the measurer. */
export function attributedString(node: SerializedNode): AttributedString {
  const runs = node.kind === 'element' ? node.props.textRuns : undefined;
  if (Array.isArray(runs) && runs.length && runs.every(run => typeof run?.text === 'string')) {
    return { text: runs.map(run => run.text).join(''), runs };
  }
  return { text: textOf(node), runs: Array.isArray(runs) ? runs : undefined };
}
